import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { isStepCount, ToolLoopAgent, toolSearch } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  loadMcpTools,
  resetMcpStateForTests,
} from "../src/infrastructure/mcp/McpToolService.js";
import {
  isPosePrimaryChat,
  MCP_SERVERS,
  resolvePoseAccessLevel,
  type McpServerDefinition,
} from "../src/infrastructure/mcp/mcpServers.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";

const WORKER_GROUP = "1203630001@g.us";
const OTHER_GROUP = "1203630002@g.us";
const ADMIN = "628111@s.whatsapp.net";
const ADMIN_LID = "9111@lid";
const WORKER = "628222@s.whatsapp.net";
const WORKER_LID = "9222@lid";
const OUTSIDER = "628999@s.whatsapp.net";

const ENV_KEYS = [
  "POSE_MCP_RO",
  "POSE_MCP_FA",
  "POSE_WORKER_GROUP_JID",
  "POSE_ADMIN_JID",
  "RPANEL_MCP_ADMIN",
  "RPANEL_MCP_RO",
] as const;
const originalEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]]),
);

function createSock(options: { failing?: boolean } = {}) {
  let calls = 0;
  const sock = {
    groupMetadata: async () => {
      calls += 1;
      if (options.failing) throw new Error("not a participant");
      return {
        participants: [
          { id: ADMIN_LID, phoneNumber: ADMIN },
          { id: WORKER_LID, phoneNumber: WORKER },
        ],
      };
    },
  } as unknown as WebSocketInfo;
  return { sock, calls: () => calls };
}

beforeEach(() => {
  process.env.POSE_MCP_RO = "ro-token";
  process.env.POSE_MCP_FA = "fa-token";
  process.env.POSE_WORKER_GROUP_JID = WORKER_GROUP;
  process.env.POSE_ADMIN_JID = ADMIN;
  process.env.RPANEL_MCP_ADMIN = "panel-admin";
  process.env.RPANEL_MCP_RO = "panel-ro";
});

afterEach(async () => {
  await resetMcpStateForTests();
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

describe("Pose MCP access", () => {
  const level = (chatJid: string, senderIds: string[], sock = createSock().sock) =>
    resolvePoseAccessLevel({ chatJid, senderIds, isBotAdmin: false, sock });

  it("gives the admin full access in DM and in the worker group", async () => {
    expect(await level(ADMIN, [ADMIN])).toBe("admin");
    expect(await level(WORKER_GROUP, [ADMIN])).toBe("admin");
    expect(await level(WORKER_GROUP, ["628111:7@s.whatsapp.net"])).toBe("admin");
  });

  it("recognises an admin who only shows up with their LID", async () => {
    expect(await level(ADMIN_LID, [ADMIN_LID])).toBe("admin");
    expect(await level(WORKER_GROUP, [ADMIN_LID])).toBe("admin");
  });

  it("gives group members read-only access in DM and in the group", async () => {
    expect(await level(WORKER, [WORKER])).toBe("worker");
    expect(await level(WORKER_LID, [WORKER_LID])).toBe("worker");
    expect(await level(WORKER_GROUP, [WORKER_LID])).toBe("worker");
  });

  it("denies outsiders and every other group, including for the admin", async () => {
    expect(await level(OUTSIDER, [OUTSIDER])).toBeNull();
    expect(await level(OTHER_GROUP, [WORKER])).toBeNull();
    expect(await level(OTHER_GROUP, [ADMIN])).toBeNull();
  });

  it("fails closed when the member list cannot be loaded", async () => {
    const { sock } = createSock({ failing: true });
    expect(await level(WORKER, [WORKER], sock)).toBeNull();
    expect(await level(WORKER_GROUP, [WORKER], sock)).toBe("worker");
  });

  it("denies everyone when the JIDs are not configured", async () => {
    delete process.env.POSE_WORKER_GROUP_JID;
    delete process.env.POSE_ADMIN_JID;
    expect(await level(ADMIN, [ADMIN])).toBeNull();
    expect(await level(WORKER_GROUP, [WORKER])).toBeNull();
  });

  it("caches the member list between messages", async () => {
    const { sock, calls } = createSock();
    await level(WORKER, [WORKER], sock);
    await level(WORKER, [WORKER], sock);
    expect(calls()).toBe(1);
  });

  it("maps each level to its own token and never falls back to the other", async () => {
    const pose = MCP_SERVERS.find((server) => server.id === "pose")!;
    const grant = (sender: string) =>
      pose.resolveAccess({
        chatJid: WORKER_GROUP,
        senderIds: [sender],
        isBotAdmin: false,
        sock: createSock().sock,
      });

    expect((await grant(ADMIN))?.token).toBe("fa-token");
    expect((await grant(WORKER))?.token).toBe("ro-token");

    delete process.env.POSE_MCP_RO;
    expect(await grant(WORKER)).toBeNull();
  });

  it("marks POSE_WORKER_GROUP_JID and POSE_ADMIN_JID DMs as primary PoseOS workspaces", async () => {
    expect(
      isPosePrimaryChat({ chatJid: WORKER_GROUP, resolvedLevel: "worker" }),
    ).toBe(true);
    expect(
      isPosePrimaryChat({ chatJid: WORKER_GROUP, resolvedLevel: "admin" }),
    ).toBe(true);
    expect(isPosePrimaryChat({ chatJid: ADMIN, resolvedLevel: "admin" })).toBe(
      true,
    );
    expect(
      isPosePrimaryChat({ chatJid: ADMIN_LID, resolvedLevel: "admin" }),
    ).toBe(true);
    expect(
      isPosePrimaryChat({ chatJid: WORKER, resolvedLevel: "worker" }),
    ).toBe(false);
    expect(
      isPosePrimaryChat({ chatJid: OTHER_GROUP, resolvedLevel: "admin" }),
    ).toBe(false);
    expect(isPosePrimaryChat({ chatJid: WORKER_GROUP, resolvedLevel: null })).toBe(
      false,
    );

    const pose = MCP_SERVERS.find((server) => server.id === "pose")!;
    const adminDmGrant = await pose.resolveAccess({
      chatJid: ADMIN,
      senderIds: [ADMIN],
      isBotAdmin: true,
      sock: createSock().sock,
    });
    expect(adminDmGrant?.isPrimary).toBe(true);
    expect(adminDmGrant?.guidance).toContain("default operational system");

    const workerGroupGrant = await pose.resolveAccess({
      chatJid: WORKER_GROUP,
      senderIds: [WORKER_LID],
      isBotAdmin: false,
      sock: createSock().sock,
    });
    expect(workerGroupGrant?.isPrimary).toBe(true);
    expect(workerGroupGrant?.guidance).toContain("official PoseOS worker workspace");

    const workerDmGrant = await pose.resolveAccess({
      chatJid: WORKER,
      senderIds: [WORKER],
      isBotAdmin: false,
      sock: createSock().sock,
    });
    expect(workerDmGrant?.isPrimary).toBe(false);
    expect(workerDmGrant?.guidance).not.toContain("official PoseOS worker workspace");
  });
});

describe("RPanel MCP access", () => {
  const panel = MCP_SERVERS.find((server) => server.id === "rpanel")!;
  const grant = (isBotAdmin: boolean, chatJid: string) =>
    panel.resolveAccess({
      chatJid,
      senderIds: [isBotAdmin ? OUTSIDER : ADMIN],
      isBotAdmin,
      sock: createSock().sock,
    });

  it("uses the bot role independently of Pose access in DMs and groups", async () => {
    for (const chat of [OUTSIDER, OTHER_GROUP]) {
      expect(await grant(true, chat)).toMatchObject({
        level: "admin",
        token: "panel-admin",
      });
      expect(await grant(false, chat)).toMatchObject({
        level: "read-only",
        token: "panel-ro",
      });
    }
  });

  it("disables access when the matching token is missing or blank", async () => {
    delete process.env.RPANEL_MCP_RO;
    expect(await grant(false, OTHER_GROUP)).toBeNull();
    process.env.RPANEL_MCP_RO = "panel-ro";
    process.env.RPANEL_MCP_ADMIN = "  ";
    expect(await grant(true, OTHER_GROUP)).toBeNull();
  });
});

describe("MCP tools", () => {
  let http: ReturnType<typeof Bun.serve>;
  let calls: Array<{ auth: string | null; name: string; args: unknown }>;
  let listCalls: number;

  beforeAll(() => {
    http = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        if (request.method !== "POST") return new Response(null, { status: 405 });
        const auth = request.headers.get("authorization");
        const { id, method, params } = (await request.json()) as any;
        if (id === undefined) return new Response(null, { status: 202 });

        const respond = (body: object) =>
          Response.json({ jsonrpc: "2.0", id, ...body });
        if (method === "initialize") {
          return respond({
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "fake", version: "1.0.0" },
              instructions: "Fake server instructions.",
            },
          });
        }
        if (method === "tools/list") {
          listCalls += 1;
          const tools = [
            {
              name: "list_orders",
              description: "List orders",
              inputSchema: { type: "object", properties: {} },
            },
          ] as object[];
          if (auth === "Bearer fa-token") {
            tools.push({
              name: "delete_order",
              description: "Delete an order. Requires confirm: true.",
              inputSchema: {
                type: "object",
                properties: {
                  orderId: { type: "string" },
                  reason: { type: "string" },
                  confirm: { type: "boolean" },
                },
                required: ["orderId"],
              },
            });
          }
          return respond({ result: { tools } });
        }
        if (method === "tools/call") {
          calls.push({ auth, name: params.name, args: params.arguments });
          const text =
            params.name === "list_orders" ? "x".repeat(30_000) : "deleted";
          return respond({ result: { content: [{ type: "text", text }] } });
        }
        return respond({ error: { code: -32601, message: "Method not found" } });
      },
    });
  });

  afterAll(() => http.stop(true));

  beforeEach(() => {
    calls = [];
    listCalls = 0;
  });

  const load = (
    level: "admin" | "worker" | null,
    overrides: Partial<McpServerDefinition> = {},
    sessionKey = "chat:user",
  ) =>
    loadMcpTools(
      {
        chatJid: ADMIN,
        senderIds: [ADMIN],
        isBotAdmin: level === "admin",
        sock: createSock().sock,
        sessionKey,
      },
      [
        {
          id: "pose",
          name: "PoseOS",
          url: `http://127.0.0.1:${http.port}/mcp`,
          resolveAccess: async () =>
            level && {
              level,
              token: level === "admin" ? "fa-token" : "ro-token",
              guidance: `Guidance for ${level}.`,
            },
          ...overrides,
        },
      ],
    );

  const run = (tools: Awaited<ReturnType<typeof load>>["tools"], name: string, args: object) =>
    (tools[name] as any).execute(args, { toolCallId: "1", messages: [] });

  it("exposes only the tools of the granted level, prefixed and deferred", async () => {
    const worker = await load("worker");
    expect(Object.keys(worker.tools)).toEqual(["pose_list_orders"]);
    expect(worker.tools.pose_list_orders!.deferLoading).toBe(true);
    expect(worker.instructions).toContain("pose_list_orders");
    expect(worker.instructions).toContain("Guidance for worker.");
    expect(worker.instructions).toContain("Fake server instructions.");
    expect(worker.instructions).not.toContain("ro-token");

    const admin = await load("admin");
    expect(Object.keys(admin.tools)).toEqual([
      "pose_list_orders",
      "pose_delete_order",
    ]);

    await run(worker.tools, "pose_list_orders", {});
    await run(admin.tools, "pose_list_orders", {});
    expect(calls.map(({ auth }) => auth)).toEqual([
      "Bearer ro-token",
      "Bearer fa-token",
    ]);
  });

  it("adds nothing for users without access", async () => {
    expect(await load(null)).toEqual({ tools: {}, instructions: "" });
    expect(listCalls).toBe(0);
  });

  it("reuses the connection and truncates oversized results", async () => {
    await load("worker");
    const { tools } = await load("worker");
    expect(listCalls).toBe(1);

    const result = await run(tools, "pose_list_orders", {});
    expect(result.content[0].text.length).toBeLessThan(25_000);
    expect(result.content[0].text).toContain("Result truncated");
  });

  it("keeps the AI turn alive when the server is unreachable", async () => {
    const result = await load("worker", { url: "http://127.0.0.1:1/mcp" });
    expect(result.tools).toEqual({});
    expect(result.instructions).toContain("unreachable");
  });

  it("runs a confirmed action only in the turn after it was proposed", async () => {
    const args = { orderId: "A1", reason: "dup", confirm: true };

    const first = await load("admin");
    for (let attempt = 0; attempt < 2; attempt++) {
      const blocked = await run(first.tools, "pose_delete_order", args);
      expect(blocked.content[0].text).toContain("NOT EXECUTED");
    }
    expect(calls).toHaveLength(0);

    const second = await load("admin");
    expect(second.instructions).toContain('"orderId":"A1"');
    const other = await run(second.tools, "pose_delete_order", {
      ...args,
      orderId: "B2",
    });
    expect(other.content[0].text).toContain("NOT EXECUTED");
    const done = await run(second.tools, "pose_delete_order", {
      ...args,
      reason: "duplicate order",
    });
    expect(done.content[0].text).toBe("deleted");
    expect(calls).toHaveLength(1);
  });

  it("drops a proposed action when the next turn does not use it", async () => {
    const args = { orderId: "A1", confirm: true };
    await run((await load("admin")).tools, "pose_delete_order", args);
    await load("admin");
    const third = await load("admin");
    await run(third.tools, "pose_delete_order", args);
    expect(calls).toHaveLength(0);
  });

  it("does not share confirmations between sessions", async () => {
    const args = { orderId: "A1", confirm: true };
    await run((await load("admin")).tools, "pose_delete_order", args);
    const other = await load("admin", {}, "chat:other");
    await run(other.tools, "pose_delete_order", args);
    expect(calls).toHaveLength(0);
  });

  it("works through tool_search in the agent loop", async () => {
    const { tools } = await load("worker");
    const offered: string[][] = [];
    const steps = [
      { toolName: "tool_search", input: '{"query":"list orders"}' },
      { toolName: "pose_list_orders", input: "{}" },
      null,
    ];
    const model = new MockLanguageModelV4({
      doGenerate: async (options: any) => {
        offered.push((options.tools ?? []).map((item: any) => item.name));
        const step = steps[offered.length - 1];
        return {
          content: step
            ? [{ type: "tool-call", toolCallId: `c${offered.length}`, ...step }]
            : [{ type: "text", text: "selesai" }],
          finishReason: {
            unified: step ? "tool-calls" : "stop",
            raw: undefined,
          },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        } as any;
      },
    });

    const agent = new ToolLoopAgent({
      model,
      tools: { tool_search: toolSearch({ maxResults: 5 }), ...tools },
      stopWhen: isStepCount(5),
    });
    const result = await agent.generate({ prompt: "cek order" });

    expect(offered[0]).toEqual(["tool_search"]);
    expect(offered[1]).toContain("pose_list_orders");
    expect(calls.map(({ name }) => name)).toEqual(["list_orders"]);
    expect(result.text).toBe("selesai");
  });

  it("renders a primary workspace catalog and orders primary servers first", async () => {
    const result = await loadMcpTools(
      {
        chatJid: ADMIN,
        senderIds: [ADMIN],
        isBotAdmin: true,
        sock: createSock().sock,
        sessionKey: "primary:test",
      },
      [
        {
          id: "rpanel",
          name: "RPanel",
          url: `http://127.0.0.1:${http.port}/mcp`,
          resolveAccess: async () => ({
            level: "admin",
            token: "ro-token",
            guidance: "Secondary guidance.",
          }),
        },
        {
          id: "pose",
          name: "PoseOS",
          url: `http://127.0.0.1:${http.port}/mcp`,
          resolveAccess: async () => ({
            level: "admin",
            token: "fa-token",
            isPrimary: true,
            guidance: "Primary PoseOS guidance.",
          }),
        },
      ],
    );

    const poseIndex = result.instructions.indexOf("### PRIMARY WORKSPACE: PoseOS (MCP)");
    const panelIndex = result.instructions.indexOf("### RPanel (MCP)");
    expect(poseIndex).toBeGreaterThanOrEqual(0);
    expect(panelIndex).toBeGreaterThan(poseIndex);
    expect(result.instructions).toContain("- pose_list_orders: List orders");
    expect(result.instructions).toContain("- pose_delete_order: Delete an order.");
    expect(result.tools.pose_list_orders!.deferLoading).toBe(true);
  });
});
