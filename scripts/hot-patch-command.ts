import "dotenv/config";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const COMMANDS_PREFIX = "src/app/commands/";
const COMMAND_FILE_RE = /^src\/app\/commands\/[A-Za-z][A-Za-z0-9_-]*\.ts$/;
const PROMPT_FILE_RE = /^src\/app\/commands\/prompts\/[A-Za-z0-9_-]+\.md$/;

function isPatchablePath(relPath: string): boolean {
  return (
    !relPath.endsWith(".d.ts") &&
    (COMMAND_FILE_RE.test(relPath) || PROMPT_FILE_RE.test(relPath))
  );
}

function normalizeUserArg(raw: string): string {
  let clean = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean.includes("/")) {
    if (clean.endsWith(".md")) {
      clean = `${COMMANDS_PREFIX}prompts/${clean}`;
    } else {
      clean = `${COMMANDS_PREFIX}${clean.endsWith(".ts") ? clean : `${clean}.ts`}`;
    }
  } else if (clean.startsWith("prompts/")) {
    clean = `${COMMANDS_PREFIX}${clean}`;
  }
  return clean;
}

function getChangedCommandFiles(): string[] {
  const result = spawnSync("git", ["status", "--porcelain"], {
    encoding: "utf-8",
  });
  if (result.status !== 0) {
    throw new Error(`git status failed: ${result.stderr || result.stdout}`);
  }
  const files: string[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const rawPath = line.slice(3).trim();
    const finalPath = rawPath.includes(" -> ")
      ? rawPath.split(" -> ").pop()!.trim()
      : rawPath;
    const normalized = finalPath.replace(/\\/g, "/");
    if (isPatchablePath(normalized)) {
      files.push(normalized);
    }
  }
  return files;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let useChanged = false;
  let skipTypecheck = false;
  let urlOverride: string | undefined;
  const rawTargets: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--changed") {
      useChanged = true;
    } else if (arg === "--no-typecheck") {
      skipTypecheck = true;
    } else if (arg === "--url" && args[i + 1]) {
      urlOverride = args[++i];
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: bun run patch:cmd [options] <CommandFile...>

Options:
  --changed         Patch modified/untracked files under src/app/commands/
  --no-typecheck    Skip local 'bun run typecheck' before sending patch
  --url <baseUrl>   Override BOT_API_URL

Examples:
  bun run patch:cmd DownloaderCommand
  bun run patch:cmd src/app/commands/prompts/nexa-system-prompt.md
  bun run patch:cmd --changed`);
      return;
    } else {
      rawTargets.push(arg);
    }
  }

  const baseUrl = (urlOverride || process.env.BOT_API_URL || "")
    .trim()
    .replace(/\/$/, "");
  if (!baseUrl) {
    console.error("Missing BOT_API_URL (set env var or pass --url https://your-bot-host).");
    process.exit(1);
  }

  const paths = new Set<string>();
  if (useChanged) {
    for (const file of getChangedCommandFiles()) {
      paths.add(file);
    }
  }
  for (const target of rawTargets) {
    paths.add(normalizeUserArg(target));
  }

  if (paths.size === 0) {
    console.error("No command or prompt files specified to patch.");
    process.exit(1);
  }

  const files: Array<{ path: string; content: string }> = [];
  for (const relPath of paths) {
    if (!isPatchablePath(relPath)) {
      console.error(
        `Refusing to hot-patch "${relPath}". Only src/app/commands/*.ts and src/app/commands/prompts/*.md are supported; core files require a restart/redeploy.`,
      );
      process.exit(1);
    }
    const fullPath = resolve(relPath);
    if (!existsSync(fullPath)) {
      console.error(`File not found: ${relPath}`);
      process.exit(1);
    }
    files.push({
      path: relPath,
      content: readFileSync(fullPath, "utf-8"),
    });
  }

  if (!skipTypecheck) {
    console.log("Running typecheck before hot-patch...");
    const check = spawnSync("bun", ["run", "typecheck"], { stdio: "inherit" });
    if (check.status !== 0) {
      console.error("Typecheck failed; aborting hot-patch.");
      process.exit(1);
    }
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const patchToken = process.env.COMMAND_PATCH_TOKEN?.trim();
  if (patchToken) {
    headers.Authorization = `Bearer ${patchToken}`;
  } else {
    const username = process.env.API_USERNAME || "admin";
    const password = process.env.API_PASSWORD || "admin123";
    headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  }

  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/api/commands/hot-patch`, {
    method: "POST",
    headers,
    body: JSON.stringify({ files }),
  });

  const text = await response.text();
  if (!response.ok) {
    console.error(`Hot-patch failed (HTTP ${response.status}): ${text}`);
    process.exit(1);
  }

  const elapsed = Date.now() - startedAt;
  const parsed = JSON.parse(text) as {
    patched?: Array<{ path: string; kind: string; commandName?: string }>;
  };
  console.log(`Zero-downtime hot-patch succeeded in ${elapsed}ms:`);
  for (const item of parsed.patched ?? []) {
    const label = item.commandName ? ` (command: ${item.commandName})` : "";
    console.log(`  - ${item.path}${label}`);
  }
}

main().catch((error) => {
  console.error("Hot-patch error:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
