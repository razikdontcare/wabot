import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { StoredCommandRecord } from "../src/domain/models/CommandDefinition.js";
import { CommandRegistryService } from "../src/domain/services/CommandRegistryService.js";
import type { CommandStore } from "../src/domain/services/CommandStore.js";
import { loadBuiltinCommands } from "../src/shared/utils/commandLoader.js";
import {
  CommandHotPatchService,
  CommandPatchBadRequestError,
  CommandPatchValidationError,
} from "../src/infrastructure/web/CommandHotPatchService.js";
import { registerCommandRoutes } from "../src/infrastructure/web/commandRoutes.js";
import { createApiApp } from "../src/api.js";

class MemoryStore implements CommandStore {
  records = new Map<string, StoredCommandRecord>();
  async list() {
    return [...this.records.values()];
  }
  async upsert(record: StoredCommandRecord) {
    this.records.set(record._id, record);
  }
  async delete(id: string) {
    return this.records.delete(id);
  }
  async ensureIndexes() {}
}

function makeCommandSource(version: string, name = "pinger"): string {
  return `export class PingerCommand {
  static commandInfo = {
    name: "${name}",
    aliases: ["pg"],
    description: "Pinger ${version}",
    category: "utility",
    commandClass: PingerCommand,
  };
  async handleCommand() {
    return "${version}";
  }
}
`;
}

describe("CommandHotPatchService (zero-downtime command hot-patching)", () => {
  let rootDir: string;
  let commandsDir: string;
  let promptsDir: string;
  let loadCalls: number;
  let promptsReloaded: number;
  let registry: CommandRegistryService;
  let service: CommandHotPatchService;
  const originalPatchToken = process.env.COMMAND_PATCH_TOKEN;

  beforeEach(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "wabot-hotpatch-"));
    commandsDir = rootDir;
    promptsDir = join(rootDir, "prompts");
    writeFileSync(join(commandsDir, "PingerCommand.ts"), makeCommandSource("v1"), "utf-8");

    loadCalls = 0;
    promptsReloaded = 0;
    registry = new CommandRegistryService(
      new MemoryStore(),
      async (options) => {
        loadCalls++;
        return loadBuiltinCommands(commandsDir, options);
      },
    );
    await registry.initialize();

    service = new CommandHotPatchService({
      registry,
      commandsDir,
      promptsDir,
      reloadPrompts: () => {
        promptsReloaded++;
        return ["nexa"];
      },
    });
  });

  afterEach(() => {
    if (originalPatchToken === undefined) {
      delete process.env.COMMAND_PATCH_TOKEN;
    } else {
      process.env.COMMAND_PATCH_TOKEN = originalPatchToken;
    }
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("hot-patches a single command without reloading all built-ins and preserves overrides", async () => {
    await registry.updateBuiltin("pinger", { cooldown: 7000, enabled: false }, "api");
    expect(loadCalls).toBe(1);

    const result = await service.applyPatchBatch([
      {
        path: "src/app/commands/PingerCommand.ts",
        content: makeCommandSource("v2"),
      },
    ]);

    expect(result.ok).toBe(true);
    expect(result.zeroDowntime).toBe(true);
    expect(result.patched[0]).toMatchObject({
      path: "PingerCommand.ts",
      kind: "command",
      commandName: "pinger",
    });
    // Only the patched file was imported; full directory scan was NOT re-run.
    expect(loadCalls).toBe(1);

    const view = registry.getSync("pinger")!;
    expect(view.description).toBe("Pinger v2");
    expect(view.cooldown).toBe(7000);
    expect(view.enabled).toBe(false);
    const instance = new view.commandClass!() as unknown as {
      handleCommand: () => Promise<string>;
    };
    expect(await instance.handleCommand()).toBe("v2");
  });

  it("rejects broken syntax with ValidationError, cleans staging files, and leaves live command intact", async () => {
    await expect(
      service.applyPatchBatch([
        { path: "PingerCommand.ts", content: "export class Broken { @@INVALID" },
      ]),
    ).rejects.toBeInstanceOf(CommandPatchValidationError);

    expect(readdirSync(commandsDir).some((f) => f.startsWith(".hotpatch-staging-"))).toBe(false);
    expect(registry.getSync("pinger")?.description).toBe("Pinger v1");
    expect(readFileSync(join(commandsDir, "PingerCommand.ts"), "utf-8")).toContain("Pinger v1");
  });

  it("rejects path traversal and non-command core paths with BadRequestError", async () => {
    for (const badPath of [
      "../handlers/CommandHandler.ts",
      "../../api.ts",
      "Foo.d.ts",
      "sub/NestedCommand.ts",
    ]) {
      await expect(
        service.applyPatchBatch([{ path: badPath, content: "export const x = 1;" }]),
      ).rejects.toBeInstanceOf(CommandPatchBadRequestError);
    }
  });

  it("hot-patches prompt markdown files atomically and reloads prompt catalog", async () => {
    const result = await service.applyPatchBatch([
      {
        path: "src/app/commands/prompts/nexa-system-prompt.md",
        content: "# Nexa Updated\nHello!",
      },
    ]);

    expect(result.patched[0]).toMatchObject({
      path: "prompts/nexa-system-prompt.md",
      kind: "prompt",
    });
    expect(promptsReloaded).toBe(1);
    expect(readFileSync(join(promptsDir, "nexa-system-prompt.md"), "utf-8")).toBe(
      "# Nexa Updated\nHello!",
    );
  });

  it("reloads a single command from disk via reloadSingleOrAll by name without reloading others", async () => {
    writeFileSync(join(commandsDir, "PingerCommand.ts"), makeCommandSource("v3"), "utf-8");

    const app = new Hono();
    registerCommandRoutes(app, async () => registry, () => service);

    const res = await app.request("/api/commands/reload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "pinger" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { mode: string; reloaded: Array<{ commandName: string }> };
    expect(json.mode).toBe("single");
    expect(json.reloaded[0].commandName).toBe("pinger");
    expect(loadCalls).toBe(1);
    expect(registry.getSync("pinger")?.description).toBe("Pinger v3");
  });

  it("allows COMMAND_PATCH_TOKEN Bearer auth only on hot-patch/reload routes", async () => {
    process.env.COMMAND_PATCH_TOKEN = "secret-patch-token";
    const app = createApiApp({ username: "admin", password: "pw" });

    // Wrong bearer rejected on hot-patch
    const badRes = await app.request("/api/commands/reload", {
      method: "POST",
      headers: {
        authorization: "Bearer wrong-token",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(badRes.status).toBe(401);

    // Valid bearer passes auth middleware on /api/commands/reload (reaches route handler -> 400 missing params)
    const okRes = await app.request("/api/commands/reload", {
      method: "POST",
      headers: {
        authorization: "Bearer secret-patch-token",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(okRes.status).toBe(400);

    // Valid bearer is NOT accepted on unrelated API routes
    const otherRes = await app.request("/api/status", {
      headers: { authorization: "Bearer secret-patch-token" },
    });
    expect(otherRes.status).toBe(401);
  });
});
