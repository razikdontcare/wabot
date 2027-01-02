import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { CommandInfo } from "../../app/handlers/CommandInterface.js";
import type { CommandRegistry } from "../../domain/services/CommandRegistryService.js";
import {
  DEFAULT_COMMANDS_DIR,
  evictCommandModuleCache,
  loadBuiltinCommandFile,
  selectCommandFiles,
} from "../../shared/utils/commandLoader.js";
import { reloadPromptCatalog } from "../../shared/utils/promptLoader.js";
import { log } from "../config/config.js";

const MAX_FILES_PER_BATCH = 20;
const MAX_FILE_BYTES = 512 * 1024;
const COMMAND_FILE_RE = /^[A-Za-z][A-Za-z0-9_-]*\.ts$/;
const PROMPT_FILE_RE = /^prompts\/([A-Za-z0-9_-]+\.md)$/;

export class CommandPatchBadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandPatchBadRequestError";
  }
}

export class CommandPatchValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandPatchValidationError";
  }
}

export interface NormalizedPatchTarget {
  kind: "command" | "prompt";
  relativePath: string;
  fileName: string;
}

export interface PatchFileInput {
  path: string;
  content: string;
}

export interface PatchedItemSummary {
  path: string;
  kind: "command" | "prompt";
  commandName?: string;
  aliases?: string[];
  reloadedAt: string;
}

export interface HotPatchResult {
  ok: true;
  zeroDowntime: true;
  patched: PatchedItemSummary[];
}

export interface HotReloadResult {
  ok: true;
  mode: "single" | "all";
  reloaded: Array<{
    commandName: string;
    aliases: string[];
    file?: string;
  }>;
}

export function normalizePatchPath(rawPath: string): NormalizedPatchTarget {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw new CommandPatchBadRequestError("Patch file path must be a non-empty string");
  }

  let cleaned = rawPath.trim().replace(/\\/g, "/");
  cleaned = cleaned.replace(/^\.\//, "");
  if (cleaned.startsWith("/") || /^[A-Za-z]:\//.test(cleaned)) {
    throw new CommandPatchBadRequestError(
      `Absolute paths are not allowed: "${rawPath}". Only src/app/commands/*.ts and src/app/commands/prompts/*.md can be hot-patched.`,
    );
  }
  if (cleaned.includes("..")) {
    throw new CommandPatchBadRequestError(
      `Path traversal is not allowed: "${rawPath}".`,
    );
  }

  if (cleaned.startsWith("src/app/commands/")) {
    cleaned = cleaned.slice("src/app/commands/".length);
  }

  if (cleaned.endsWith(".d.ts")) {
    throw new CommandPatchBadRequestError(
      `Declaration files cannot be hot-patched: "${rawPath}".`,
    );
  }

  if (COMMAND_FILE_RE.test(cleaned)) {
    return {
      kind: "command",
      relativePath: cleaned,
      fileName: cleaned,
    };
  }

  const promptMatch = cleaned.match(PROMPT_FILE_RE);
  if (promptMatch) {
    return {
      kind: "prompt",
      relativePath: `prompts/${promptMatch[1]}`,
      fileName: promptMatch[1],
    };
  }

  throw new CommandPatchBadRequestError(
    `Unsupported hot-patch path: "${rawPath}". Only command files (src/app/commands/*.ts) and prompt files (src/app/commands/prompts/*.md) support zero-downtime hot-patching; core/shared files require a normal deploy/restart.`,
  );
}

interface StagedEntry {
  target: NormalizedPatchTarget;
  finalPath: string;
  stagingPath: string;
  content: string;
  loadedInfo?: CommandInfo;
  previousName?: string;
  previousBytes: Buffer | null;
}

export interface CommandHotPatchServiceOptions {
  registry: CommandRegistry;
  commandsDir?: string;
  promptsDir?: string;
  reloadPrompts?: () => string[];
}

export class CommandHotPatchService {
  private readonly registry: CommandRegistry;
  private readonly commandsDir: string;
  private readonly promptsDir: string;
  private readonly reloadPrompts: () => string[];
  private readonly fileToCommandName = new Map<string, string>();
  private indexInitialized = false;

  constructor(options: CommandHotPatchServiceOptions) {
    this.registry = options.registry;
    this.commandsDir = options.commandsDir ?? DEFAULT_COMMANDS_DIR;
    this.promptsDir = options.promptsDir ?? join(this.commandsDir, "prompts");
    this.reloadPrompts = options.reloadPrompts ?? reloadPromptCatalog;
  }

  async applyPatchBatch(files: PatchFileInput[]): Promise<HotPatchResult> {
    if (!Array.isArray(files) || files.length === 0) {
      throw new CommandPatchBadRequestError("Provide at least one file to hot-patch");
    }
    if (files.length > MAX_FILES_PER_BATCH) {
      throw new CommandPatchBadRequestError(
        `Too many files in one patch batch (max ${MAX_FILES_PER_BATCH})`,
      );
    }

    const seenPaths = new Set<string>();
    const validated: Array<{ target: NormalizedPatchTarget; content: string }> = [];

    for (const file of files) {
      if (!file || typeof file.content !== "string") {
        throw new CommandPatchBadRequestError("Each patch entry must include string path and content");
      }
      const target = normalizePatchPath(file.path);
      if (seenPaths.has(target.relativePath)) {
        throw new CommandPatchBadRequestError(`Duplicate patch path in batch: "${target.relativePath}"`);
      }
      seenPaths.add(target.relativePath);

      const bytes = Buffer.byteLength(file.content, "utf-8");
      if (bytes === 0) {
        throw new CommandPatchBadRequestError(`Patch file content cannot be empty: "${target.relativePath}"`);
      }
      if (bytes > MAX_FILE_BYTES) {
        throw new CommandPatchBadRequestError(
          `Patch file "${target.relativePath}" exceeds max size of ${MAX_FILE_BYTES} bytes`,
        );
      }

      validated.push({ target, content: file.content });
    }

    await this.ensureCommandIndex();

    const staged: StagedEntry[] = [];
    const createdStagingPaths: string[] = [];

    try {
      // Stage and validate every file before modifying any live file.
      const claimedNamesInBatch = new Map<string, string>();
      const existingBuiltins = new Set(
        this.registry
          .listSync()
          .filter((entry) => entry.source === "builtin")
          .map((entry) => entry.name.toLowerCase()),
      );

      for (const item of validated) {
        const isCommand = item.target.kind === "command";
        const dir = isCommand ? this.commandsDir : this.promptsDir;
        await fs.mkdir(dir, { recursive: true });

        const finalPath = join(dir, item.target.fileName);
        const stagingName = isCommand
          ? `.hotpatch-staging-${randomUUID()}.ts`
          : `.hotpatch-staging-${randomUUID()}.md`;
        const stagingPath = join(dir, stagingName);

        await fs.writeFile(stagingPath, item.content, "utf-8");
        createdStagingPaths.push(stagingPath);

        let previousBytes: Buffer | null = null;
        try {
          previousBytes = await fs.readFile(finalPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err;
          }
        }

        const entry: StagedEntry = {
          target: item.target,
          finalPath,
          stagingPath,
          content: item.content,
          previousBytes,
        };

        if (isCommand) {
          let loadedInfo: CommandInfo;
          try {
            loadedInfo = await loadBuiltinCommandFile(stagingPath, {
              cacheBust: true,
            });
          } catch (error) {
            throw new CommandPatchValidationError(
              `Validation failed for "${item.target.relativePath}": ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          } finally {
            evictCommandModuleCache(stagingPath);
          }

          let previousName = this.fileToCommandName.get(item.target.fileName);
          if (!previousName && previousBytes) {
            try {
              const currentInfo = await loadBuiltinCommandFile(finalPath);
              previousName = currentInfo.name.toLowerCase();
              this.fileToCommandName.set(item.target.fileName, previousName);
            } catch {
              // Live file could not be inspected; proceed without previousName
            }
          }

          const nextName = loadedInfo.name.toLowerCase();
          const batchOwner = claimedNamesInBatch.get(nextName);
          if (batchOwner && batchOwner !== item.target.relativePath) {
            throw new CommandPatchValidationError(
              `Command name "${nextName}" is claimed by both "${batchOwner}" and "${item.target.relativePath}"`,
            );
          }
          claimedNamesInBatch.set(nextName, item.target.relativePath);

          if (existingBuiltins.has(nextName) && nextName !== previousName) {
            // Check whether another file owns this name
            const ownedByOtherFile = [...this.fileToCommandName.entries()].some(
              ([fileName, cmdName]) =>
                cmdName === nextName && fileName !== item.target.fileName,
            );
            if (ownedByOtherFile) {
              throw new CommandPatchValidationError(
                `Command name "${nextName}" in "${item.target.relativePath}" collides with another built-in command`,
              );
            }
          }

          entry.loadedInfo = loadedInfo;
          entry.previousName = previousName;
        }

        staged.push(entry);
      }

      // Commit atomically with rollback support on unexpected error.
      const committed: StagedEntry[] = [];
      const patchedSummaries: PatchedItemSummary[] = [];
      let promptsTouched = false;

      try {
        for (const entry of staged) {
          await fs.rename(entry.stagingPath, entry.finalPath);
          // Remove from staging cleanup list once moved into place
          const idx = createdStagingPaths.indexOf(entry.stagingPath);
          if (idx >= 0) createdStagingPaths.splice(idx, 1);
          committed.push(entry);
        }

        const reloadedAt = new Date().toISOString();
        for (const entry of committed) {
          if (entry.target.kind === "command") {
            // Re-import from the final path so stack traces show the real filename.
            const freshInfo = await loadBuiltinCommandFile(entry.finalPath, {
              cacheBust: true,
            });
            const view = await this.registry.upsertBuiltin(
              freshInfo,
              entry.previousName,
            );
            this.fileToCommandName.set(entry.target.fileName, view.name);

            patchedSummaries.push({
              path: entry.target.relativePath,
              kind: "command",
              commandName: view.name,
              aliases: view.aliases ?? [],
              reloadedAt,
            });
            log.info(
              `[HotPatch] Reloaded command "${view.name}" from ${entry.target.relativePath}`,
            );
          } else {
            promptsTouched = true;
            patchedSummaries.push({
              path: entry.target.relativePath,
              kind: "prompt",
              reloadedAt,
            });
            log.info(`[HotPatch] Updated prompt ${entry.target.relativePath}`);
          }
        }

        if (promptsTouched) {
          this.reloadPrompts();
        }

        return {
          ok: true,
          zeroDowntime: true,
          patched: patchedSummaries,
        };
      } catch (commitError) {
        // Best-effort rollback of already-renamed files
        for (const entry of committed) {
          try {
            if (entry.previousBytes !== null) {
              await fs.writeFile(entry.finalPath, entry.previousBytes);
            } else {
              await fs.unlink(entry.finalPath).catch(() => {});
            }
          } catch (rollbackError) {
            log.error(
              `[HotPatch] Rollback failed for ${entry.target.relativePath}:`,
              rollbackError,
            );
          }
        }
        throw commitError;
      }
    } finally {
      await Promise.allSettled(
        createdStagingPaths.map(async (p) => {
          evictCommandModuleCache(p);
          await fs.unlink(p).catch(() => {});
        }),
      );
    }
  }

  async reloadSingleOrAll(input: {
    file?: string;
    name?: string;
    all?: boolean;
  }): Promise<HotReloadResult> {
    if (input.all === true) {
      const views = await this.registry.reloadBuiltins();
      this.indexInitialized = false;
      log.info(`[HotReload] Reloaded all ${views.length} built-in commands`);
      return {
        ok: true,
        mode: "all",
        reloaded: views.map((view) => ({
          commandName: view.name,
          aliases: view.aliases ?? [],
        })),
      };
    }

    let targetFile: string | undefined;
    if (input.file?.trim()) {
      const normalized = normalizePatchPath(input.file);
      if (normalized.kind !== "command") {
        throw new CommandPatchBadRequestError(
          `"${input.file}" is a prompt file, not a command .ts file`,
        );
      }
      targetFile = normalized.fileName;
    } else if (input.name?.trim()) {
      await this.ensureCommandIndex();
      const lookup = input.name.trim().toLowerCase();
      const resolvedView = this.registry.getSync(lookup);
      const canonical = resolvedView?.source === "builtin" ? resolvedView.name : lookup;

      for (const [fileName, cmdName] of this.fileToCommandName.entries()) {
        if (cmdName === canonical) {
          targetFile = fileName;
          break;
        }
      }

      if (!targetFile) {
        throw new CommandPatchBadRequestError(
          `Could not locate built-in command file for "${input.name}"`,
        );
      }
    } else {
      throw new CommandPatchBadRequestError(
        "Provide one of: file, name, or all: true",
      );
    }

    const fullPath = join(this.commandsDir, targetFile);
    try {
      await fs.access(fullPath);
    } catch {
      throw new CommandPatchBadRequestError(`Command file not found: "${targetFile}"`);
    }

    const previousName = this.fileToCommandName.get(targetFile);
    let loadedInfo: CommandInfo;
    try {
      loadedInfo = await loadBuiltinCommandFile(fullPath, { cacheBust: true });
    } catch (error) {
      throw new CommandPatchValidationError(
        `Reload failed for "${targetFile}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const view = await this.registry.upsertBuiltin(loadedInfo, previousName);
    this.fileToCommandName.set(targetFile, view.name);
    log.info(`[HotReload] Reloaded single command "${view.name}" (${targetFile})`);

    return {
      ok: true,
      mode: "single",
      reloaded: [
        {
          commandName: view.name,
          aliases: view.aliases ?? [],
          file: targetFile,
        },
      ],
    };
  }

  private async ensureCommandIndex(): Promise<void> {
    if (this.indexInitialized) return;
    this.indexInitialized = true;

    try {
      const files = selectCommandFiles(this.commandsDir);
      for (const file of files) {
        try {
          const info = await loadBuiltinCommandFile(join(this.commandsDir, file));
          this.fileToCommandName.set(file, info.name.toLowerCase());
        } catch {
          // Ignore invalid/untracked files when building lookup index
        }
      }
    } catch {
      // Directory may not exist yet in isolated tests
    }
  }
}
