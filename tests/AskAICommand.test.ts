import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import * as ai from "ai";
import * as userRoles from "../src/shared/utils/userRoles.js";
import * as mcp from "../src/infrastructure/mcp/McpToolService.js";
import { AIConversationService } from "../src/domain/services/AIConversationService.js";
import { AIResponseService } from "../src/domain/services/AIResponseService.js";
import type { UserPreference } from "../src/domain/services/UserPreferenceService.js";
import {
  AskAICommand,
  clearActiveAIRunsForTests,
} from "../src/app/commands/AskAICommand.js";
import {
  clearTrackedAIMessagesForTests,
  isTrackedAIMessageId,
} from "../src/shared/utils/aiReplyTracker.js";

describe("AskAICommand UX & Streaming", () => {
  let command: AskAICommand;
  let mockSock: any;
  const originalSumopodKey = process.env.SUMOPOD_API_KEY;

  beforeEach(() => {
    process.env.SUMOPOD_API_KEY = "test-sumopod-key";
    spyOn(userRoles, "getUserRolesConsideringAlt").mockResolvedValue([]);
    spyOn(mcp, "loadMcpTools").mockResolvedValue({ tools: {}, instructions: "" });
    spyOn(AIConversationService, "getInstance").mockReturnValue({
      addMessage: mock(async () => {}),
      getConversationContext: async () => ({
        messages: [{ role: "user", content: "nexa" }],
      }),
    } as unknown as AIConversationService);
    spyOn(AIResponseService, "getInstance").mockReturnValue({
      getGroupResponses: async () => [],
      saveResponse: async () => {},
    } as unknown as AIResponseService);
    command = new AskAICommand();
    let seq = 0;
    mockSock = {
      sendPresenceUpdate: mock(async () => {}),
      sendMessage: mock(async () => ({ key: { id: `status-msg-${++seq}` } })),
    };
  });

  afterEach(() => {
    mock.restore();
    clearActiveAIRunsForTests();
    clearTrackedAIMessagesForTests();
    if (originalSumopodKey === undefined) delete process.env.SUMOPOD_API_KEY;
    else process.env.SUMOPOD_API_KEY = originalSumopodKey;
  });

  it("lets Nexa take a timed break from one sender across chats, then resume", async () => {
    const judge = spyOn(ai, "generateText")
      .mockResolvedValue({ output: { intent: "none" } } as any);
    const users = new Map<string, UserPreference>();
    const set = mock(async (user: string, data: Partial<UserPreference>) => {
      users.set(user, { user, ...data });
    });
    Object.assign(command, {
      userPreferenceService: { get: async (user: string) => users.get(user), set },
    });
    const random = spyOn(Math, "random").mockReturnValue(0);
    const answer = mock(async (tools: any) => {
      if (users.size === 0) {
        await tools.nexa_ngambek.execute({ mood: "kesal" });
        await tools.nexa_ngambek.execute({ mood: "sakit_hati" });
        return { text: "aku mau sendiri dulu" };
      }
      return { text: "hai" };
    });
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: (_route: unknown, _prompt: string, tools: unknown) => ({
        generate: () => answer(tools),
      }),
    }));
    const chat = (user: string, jid: string) =>
      command.handleCommand(["nexa"], jid, user, mockSock, {} as any, { key: {} });
    const start = Date.now();
    await chat("a", "group@g.us");
    const until = users.get("a")!.nexaIgnoreUntil!.getTime();
    expect(until - start).toBeGreaterThanOrEqual(5 * 60_000);
    expect(until - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    random.mockRestore();

    mockSock.sendMessage.mockClear();
    const history = AIConversationService.getInstance().addMessage;
    await chat("a", "group@g.us");
    await chat("a", "a@s.whatsapp.net");
    expect(judge).toHaveBeenCalledTimes(2);
    expect(mockSock.sendMessage).not.toHaveBeenCalled();
    expect(history).toHaveBeenCalledTimes(2);
    expect(answer).toHaveBeenCalledTimes(1);
    await chat("b", "group@g.us");
    expect(answer).toHaveBeenCalledTimes(2);
    spyOn(Date, "now").mockReturnValue(until);
    await chat("a", "group@g.us");
    expect(answer).toHaveBeenCalledTimes(3);
    expect(judge).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["tadi aku kelewatan, harusnya aku berhenti pas kamu bilang cukup", "apology", 0.55],
    ["kursi sebelahku masih kosong, teh favoritmu udah siap 🥹", "coaxing", 0.35],
    ["aku salah tadi. boleh kita mulai dari awal?", "both", 0.75],
  ] as const)("assesses '%s' in context before ending a break", async (text, intent, chance) => {
    const context = spyOn(AIConversationService.getInstance(), "getConversationContext")
      .mockResolvedValue({
        summary: "Nexa lagi kesal karena terus digoda.",
        messages: [
          { role: "user", content: "masih mau aku isengin?", timestamp: 1 },
          { role: "assistant", content: "cukup deh aku mau sendiri dulu", timestamp: 2 },
        ],
      });
    const judge = spyOn(ai, "generateText")
      .mockResolvedValueOnce({ output: { intent } } as any)
      .mockResolvedValueOnce({ output: { intent: "none" } } as any)
      .mockResolvedValueOnce({ output: { intent } } as any);
    const until = new Date(Date.now() + 60_000);
    const preference: UserPreference = { user: "a", nexaIgnoreUntil: until };
    const clearNexaBreak = mock(async () => {
      delete preference.nexaIgnoreUntil;
    });
    Object.assign(command, {
      userPreferenceService: { get: async () => preference, clearNexaBreak },
    });
    const agent = mock((_route: unknown, _prompt: string, _tools: unknown) => ({
      generate: async () => ({ text: "ya udah, aku luluh dikit 🥺" }),
    }));
    mock.module("../src/app/agents/AskAgent.js", () => ({ createAskAgent: agent }));
    const chat = (message: string) =>
      command.handleCommand(
        message.split(" "), "a@s.whatsapp.net", "a", mockSock, {} as any,
        { key: {}, message: { extendedTextMessage: {
          text: message,
          contextInfo: { quotedMessage: { conversation: "maaf, yuk baikan" } },
        } } },
      );

    const random = spyOn(Math, "random").mockReturnValue(chance);
    await chat(text);
    expect(context).toHaveBeenCalledWith("a@s.whatsapp.net:a");
    const assessment = JSON.parse(judge.mock.calls[0][0].prompt as string);
    expect(assessment.message).toBe(text);
    expect(assessment.quote).toBe("maaf, yuk baikan");
    expect(assessment.history).toEqual([
      { role: "user", content: "masih mau aku isengin?" },
      { role: "assistant", content: "cukup deh aku mau sendiri dulu" },
    ]);
    expect(assessment.summary).toContain("terus digoda");
    expect(preference.nexaIgnoreUntil).toBe(until);
    expect(clearNexaBreak).not.toHaveBeenCalled();
    expect(mockSock.sendMessage).not.toHaveBeenCalled();

    random.mockReturnValue(chance - 0.01);
    await chat("maaf ya, ternyata kamu baperan banget wkwk");
    expect(agent).not.toHaveBeenCalled();
    await chat(text);
    expect(clearNexaBreak).toHaveBeenCalledWith("a", until);
    expect(agent.mock.calls[0][1]).toContain("make peace");
    expect(agent.mock.calls[0][2]).not.toHaveProperty("nexa_ngambek");
    await chat("hai");
    expect(judge).toHaveBeenCalledTimes(3);
    expect(agent).toHaveBeenCalledTimes(2);
    expect(agent.mock.calls[1][2]).toHaveProperty("nexa_ngambek");
    expect(clearNexaBreak).toHaveBeenCalledTimes(1);
  });

  it("stays silent without saving messages if the assessment fails or only a quote is present", async () => {
    const until = new Date(Date.now() + 60_000);
    const clearNexaBreak = mock(async () => {});
    Object.assign(command, {
      userPreferenceService: {
        get: async () => ({ user: "a", nexaIgnoreUntil: until }),
        clearNexaBreak,
      },
    });
    const judge = spyOn(ai, "generateText").mockRejectedValue(new Error("timeout"));
    const chat = (args: string[]) =>
      command.handleCommand(args, "group@g.us", "a", mockSock, {} as any, {
        key: {},
        message: { extendedTextMessage: {
          contextInfo: { quotedMessage: { conversation: "maafin aku" } },
        } },
      });
    await chat([]);
    expect(judge).not.toHaveBeenCalled();
    await chat(["aku", "salah"]);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(mockSock.sendMessage).not.toHaveBeenCalled();
    expect(AIConversationService.getInstance().addMessage).not.toHaveBeenCalled();
    expect(clearNexaBreak).not.toHaveBeenCalled();
  });

  it("keeps the original break if only an error message was sent", async () => {
    spyOn(ai, "generateText").mockResolvedValue({ output: { intent: "apology" } } as any);
    const until = new Date(Date.now() + 60_000);
    const clearNexaBreak = mock(async () => {});
    Object.assign(command, {
      userPreferenceService: {
        get: async () => ({ user: "a", nexaIgnoreUntil: until }),
        clearNexaBreak,
      },
    });
    spyOn(Math, "random").mockReturnValue(0);
    const completion = spyOn(command, "getAICompletion").mockResolvedValue({
      text: "",
      sentTexts: ["Terjadi kesalahan"],
    });
    await command.handleCommand(
      ["maaf"], "a@s.whatsapp.net", "a", mockSock, {} as any, { key: {} },
    );
    expect(completion).toHaveBeenCalledTimes(1);
    expect(clearNexaBreak).not.toHaveBeenCalled();
  });

  it("lets Nexa stay in the conversation and keeps the mood tool private to Nexa", async () => {
    spyOn(Math, "random").mockReturnValue(0.6);
    const decisions: string[] = [];
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: (_route: unknown, _prompt: string, tools: any) => ({
        generate: async () => {
          const moodTool = tools.nexa_ngambek;
          if (moodTool) {
            const mood = decisions.length ? "sakit_hati" : "kesal";
            decisions.push(await moodTool.execute({ mood }));
            decisions.push(await moodTool.execute({ mood: "sakit_hati" }));
          }
          return { text: "udah ya" };
        },
      }),
    }));
    const ask = (personality: string) =>
      command.getAICompletion(
        [{ role: "user", content: "iseng" }],
        "user@s.whatsapp.net",
        "Test",
        "",
        "user@s.whatsapp.net",
        mockSock,
        { key: {} },
        null,
        null,
        personality,
      );
    expect((await ask("nexa")).nexaBreakMinutes).toBe(0);
    expect(decisions[0]).toEqual(decisions[1]);
    expect(decisions).toHaveLength(2);
    expect((await ask("nexa")).nexaBreakMinutes).toBe(121);
    expect((await ask("luna")).nexaBreakMinutes).toBeUndefined();
    expect(decisions).toHaveLength(4);
  });

  it("sends typing presence, reaction, thinking bubble, work tool status, and edits final reply in place", async () => {
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: () => ({
        stream: async ({ onStepFinish }: any) => {
          async function* fullStream() {
            yield { type: "tool-call", toolName: "tool_search" };
            yield { type: "tool-call", toolName: "web_search" };
            yield { type: "text-delta", text: "Hasil pencarian **final**." };
          }
          await onStepFinish?.({
            toolCalls: [{ toolName: "web_search" }],
            text: "",
          });
          return {
            fullStream: fullStream(),
            text: Promise.resolve("Hasil pencarian **final**."),
          };
        },
      }),
    }));

    await command.getAICompletion(
      [{ role: "user", content: "cari berita hari ini" }],
      "user@s.whatsapp.net",
      "Test User",
      "",
      "jid@g.us",
      mockSock,
      { key: { id: "user-msg-1", remoteJid: "jid@g.us" }, pushName: "Test User" } as any,
    );

    expect(mockSock.sendPresenceUpdate).toHaveBeenCalledWith("composing", "jid@g.us");
    expect(mockSock.sendPresenceUpdate).toHaveBeenCalledWith("paused", "jid@g.us");

    const calls = mockSock.sendMessage.mock.calls;
    // React ⏳ on start and ✅ on finish
    expect(calls.some((c: any) => c[1]?.react?.text === "⏳")).toBe(true);
    expect(calls.some((c: any) => c[1]?.react?.text === "✅")).toBe(true);

    // Initial quoted "thinking..." bubble tracked for reply-to-bot continuation
    const thinkingCall = calls.find((c: any) => c[1]?.text === "thinking...");
    expect(thinkingCall).toBeDefined();
    expect(isTrackedAIMessageId("status-msg-2")).toBe(true);

    // Tool status shown for web_search, never for internal tool_search
    const toolStatusCall = calls.find(
      (c: any) =>
        c[1]?.text?.includes("AI sedang bekerja") &&
        c[1]?.text?.includes("Web Search"),
    );
    expect(toolStatusCall).toBeDefined();
    expect(
      calls.some((c: any) => c[1]?.text?.includes("Tool Search")),
    ).toBe(false);

    // Final formatted reply edited into the same status bubble
    const finalEdit = calls.find(
      (c: any) =>
        c[1]?.text === "Hasil pencarian *final*." &&
        c[1]?.edit?.id === "status-msg-2",
    );
    expect(finalEdit).toBeDefined();
  });

  it("falls back automatically to default glm model when selected model fails before output", async () => {
    const calledModels: string[] = [];

    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: (route: any) => {
        calledModels.push(route.modelId);
        return {
          stream: async () => {
            if (route.modelKey === "deepseek") {
              throw new Error("503 upstream overloaded");
            }
            async function* fullStream() {
              yield { type: "text-delta", text: "Berhasil lewat fallback." };
            }
            return {
              fullStream: fullStream(),
              text: Promise.resolve("Berhasil lewat fallback."),
            };
          },
        };
      },
    }));

    const res = await command.getAICompletion(
      [{ role: "user", content: "halo" }],
      "user@s.whatsapp.net",
      "Test User",
      "",
      "jid@s.whatsapp.net",
      mockSock,
      { key: { id: "user-msg-2", remoteJid: "jid@s.whatsapp.net" }, pushName: "Test User" } as any,
      null,
      "deepseek",
    );

    expect(calledModels).toEqual([
      "deepseek-v4.1-flash-1214",
      "glm-5.3-flash",
    ]);
    expect(res.text).toBe("Berhasil lewat fallback.");

    const calls = mockSock.sendMessage.mock.calls;
    const finalBubble = calls.find((c: any) =>
      c[1]?.text?.includes("dijawab otomatis dengan glm-5.3-flash"),
    );
    expect(finalBubble).toBeDefined();
  });

  it("categorizes rate limit errors clearly and marks ❌ reaction", async () => {
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: () => ({
        stream: async () => {
          const err = new Error("Too many requests");
          (err as any).statusCode = 429;
          throw err;
        },
      }),
    }));

    await command.getAICompletion(
      [{ role: "user", content: "halo" }],
      "user@s.whatsapp.net",
      "Test User",
      "",
      "jid@s.whatsapp.net",
      mockSock,
      { key: { id: "user-msg-3", remoteJid: "jid@s.whatsapp.net" }, pushName: "Test User" } as any,
    );

    const calls = mockSock.sendMessage.mock.calls;
    expect(calls.some((c: any) => c[1]?.text?.includes("rate limit"))).toBe(true);
    expect(calls.some((c: any) => c[1]?.react?.text === "❌")).toBe(true);
  });
});
