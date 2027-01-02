import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CommandInfo } from "../../app/handlers/CommandInterface.js";
import { log } from "../../infrastructure/config/config.js";

const COMMAND_FILE_PATTERN = /\.(ts|js)$/;
const DECLARATION_FILE_PATTERN = /\.d\.ts$/;

export const DEFAULT_COMMANDS_DIR = fileURLToPath(
  new URL("../../app/commands/", import.meta.url),
);

type CommandModule = Record<string, unknown>;

export interface LoadedBuiltinCommand {
  fileName: string;
  commandInfo: CommandInfo;
}

/**
 * Lists the importable command files in a directory, independent of the
 * runtime the process is executing on (Bun runs `.ts` directly).
 * Hidden dotfiles (such as `.hotpatch-staging-*.ts`) are skipped.
 */
export function selectCommandFiles(commandsDir: string): string[] {
  return readdirSync(commandsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(
      (name) =>
        !name.startsWith(".") &&
        COMMAND_FILE_PATTERN.test(name) &&
        !DECLARATION_FILE_PATTERN.test(name),
    )
    .sort((left, right) => left.localeCompare(right));
}

function extractCommandInfo(candidate: unknown): CommandInfo | undefined {
  if (
    candidate === null ||
    (typeof candidate !== "object" && typeof candidate !== "function")
  ) {
    return undefined;
  }

  const commandInfo = (candidate as { commandInfo?: unknown }).commandInfo;
  if (typeof commandInfo !== "object" || commandInfo === null) {
    return undefined;
  }

  const record = commandInfo as Record<string, unknown>;
  const isValid =
    typeof record.name === "string" &&
    typeof record.description === "string" &&
    typeof record.category === "string" &&
    typeof record.commandClass === "function";

  return isValid ? (commandInfo as CommandInfo) : undefined;
}

/**
 * Picks the command export from a module. A default export wins; otherwise the
 * first export carrying a valid `commandInfo` is used. This must not depend on
 * ESM namespace key ordering (multi-export files also export plain helpers).
 */
function selectCommandInfo(
  commandModule: CommandModule,
): CommandInfo | undefined {
  const defaultCommandInfo = extractCommandInfo(commandModule.default);
  if (defaultCommandInfo) {
    return defaultCommandInfo;
  }

  for (const candidate of Object.values(commandModule)) {
    const commandInfo = extractCommandInfo(candidate);
    if (commandInfo) {
      return commandInfo;
    }
  }

  return undefined;
}

const moduleRequire = createRequire(import.meta.url);

/**
 * Evicts a single file from Bun's module cache so re-importing it loads the
 * latest contents from disk with the original filename in stack traces.
 * (Bun ignores `?v=...` query strings on `file://` ESM dynamic imports.)
 */
export function evictCommandModuleCache(filePath: string): void {
  const absPath = resolve(filePath);
  const slashPath = absPath.replace(/\\/g, "/");
  const candidates = new Set([filePath, absPath, slashPath]);

  const cache = moduleRequire.cache as Record<string, unknown> | undefined;
  if (cache) {
    for (const key of candidates) {
      delete cache[key];
    }
    const lowerAbs = absPath.toLowerCase();
    for (const key of Object.keys(cache)) {
      if (key.toLowerCase() === lowerAbs) {
        delete cache[key];
      }
    }
  }

  // Fallback for Bun runtimes exposing Loader.registry
  const loaderRegistry = (
    globalThis as { Loader?: { registry?: Map<string, unknown> } }
  ).Loader?.registry;
  if (loaderRegistry) {
    for (const key of candidates) {
      loaderRegistry.delete(key);
    }
    loaderRegistry.delete(pathToFileURL(absPath).href);
  }
}

/**
 * Imports a single built-in command file and validates that it exports a valid
 * command class carrying `commandInfo`. Throws when invalid or unimportable.
 */
export async function loadBuiltinCommandFile(
  filePath: string,
  options?: { cacheBust?: boolean },
): Promise<CommandInfo> {
  if (options?.cacheBust) {
    evictCommandModuleCache(filePath);
  }
  const moduleUrl = pathToFileURL(resolve(filePath)).href;
  const commandModule = (await import(moduleUrl)) as CommandModule;
  const commandInfo = selectCommandInfo(commandModule);

  if (!commandInfo) {
    throw new Error(
      `Command file ${filePath} does not export a valid command class with commandInfo`,
    );
  }

  return commandInfo;
}

/**
 * Imports every built-in command class from `commandsDir` along with its
 * source filename. Duplicate names keep the first definition.
 */
export async function loadBuiltinCommandsWithFiles(
  commandsDir: string = DEFAULT_COMMANDS_DIR,
  options?: { cacheBust?: boolean },
): Promise<LoadedBuiltinCommand[]> {
  const files = selectCommandFiles(commandsDir);
  log.info(`Loading ${files.length} command files from ${commandsDir}`);

  const commands = new Map<string, LoadedBuiltinCommand>();

  for (const file of files) {
    try {
      const commandInfo = await loadBuiltinCommandFile(
        join(commandsDir, file),
        options,
      );

      const key = commandInfo.name.toLowerCase();
      if (commands.has(key)) {
        log.warn(
          `Duplicate command name "${commandInfo.name}" in ${file}; keeping the first definition`,
        );
        continue;
      }

      commands.set(key, { fileName: file, commandInfo });
      log.debug(`Registered command: ${commandInfo.name}`);
    } catch (error) {
      log.warn(`Failed to load command from ${file}:`, error);
    }
  }

  return [...commands.values()];
}

/**
 * Imports every built-in command class from `commandsDir` (or the shipped
 * `src/app/commands` directory) and returns its `CommandInfo`.
 *
 * Duplicate names keep the first definition, invalid exports are skipped with
 * a warning, and only an unreadable directory throws.
 */
export async function loadBuiltinCommands(
  commandsDir: string = DEFAULT_COMMANDS_DIR,
  options?: { cacheBust?: boolean },
): Promise<CommandInfo[]> {
  const entries = await loadBuiltinCommandsWithFiles(commandsDir, options);
  return entries.map((entry) => entry.commandInfo);
}
