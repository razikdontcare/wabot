import * as web from "../src/shared/utils/ai_tools.js";
import * as media from "../src/shared/utils/mediaHelper.js";
import { recentSources, clearSources } from "../src/shared/utils/readingSources.js";
import { buildConversationSessionKey } from "../src/domain/services/AIConversationService.js";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import * as ai from "ai";
import * as userRoles from "../src/shared/utils/userRoles.js";
import * as mcp from "../src/infrastructure/mcp/McpToolService.js";
import { AIConversationService } from "../src/domain/services/AIConversationService.js";
import { AIResponseService } from "../src/domain/services/AIResponseService.js";
import type { UserPreference } from "../src/domain/services/UserPreferenceService.js";
import {
  AskAICommand,
  AI_IDLE_TIMEOUT_MS,
  DEEP_RESEARCH_TIMEOUT_MS,
  DOCUMENT_READ_TIMEOUT_MS,
  NORMAL_TIMEOUT_MS,
  applyResolvedMentions,
  clearActiveAIRunsForTests,
  createActivityTimeout,
} from "../src/app/commands/AskAICommand.js";
import {
  clearPushNameCacheForTests,
  rememberPushName,
} from "../src/shared/utils/pushNameStore.js";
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


  it("routes an article overview through the full reader and reuses it for a follow-up", async () => {
    const user = "1@s.whatsapp.net";
    const key = buildConversationSessionKey(user, user);
    Object.assign(command, { userPreferenceService: { get: async () => null } });
    spyOn(media, "downloadMediaFromMessageOrQuote").mockResolvedValue(null);
    const url = "https://example.org/laporan";
    const page = spyOn(web, "web_fetch").mockImplementation(async (_url, _options, callback) => {
      const content = "Batas pendanaan 19 Juni. ".repeat(25);
      callback?.({ url, title: "Pendanaan", content });
      return content;
    });
    const captured: string[] = [];
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: () => ({
        generate: async ({ messages }: any) => {
          captured.push(messages.at(-1).content);
          return { text: "Batas pendanaan 19 Juni [bagian 1]." };
        },
      }),
    }));
    const chat = (args: string[]) =>
      command.handleCommand(args, user, user, mockSock, {} as any, { key: {} });
    try {
      await chat(["ringkas", url]);
      expect(captured[0]).toContain("Batas pendanaan 19 Juni");
      expect(captured[0]).toContain(url);
      await chat(["cari", "pendanaan"]);
      expect(captured[1]).toContain("19 Juni");
      expect(page).toHaveBeenCalledTimes(1);
    } finally {
      clearSources(key);
    }
  });

  it("quotes the active document and compares two versions without persisting raw evidence in history", async () => {
    const user = "42@s.whatsapp.net";
    const key = buildConversationSessionKey(user, user);
    Object.assign(command, { userPreferenceService: { get: async () => null } });
    const upload = spyOn(media, "downloadMediaFromMessageOrQuote").mockResolvedValue(null);
    const attach = (fileName: string, text: string) => upload.mockResolvedValueOnce({
      kind: "document", buffer: Buffer.from(text), mimetype: "text/plain",
      fileName, isQuoted: false,
    });
    const emitted: string[] = [];
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: (_route: unknown, _prompt: string, tools: any) => ({
        generate: async ({ messages }: any) => {
          emitted.push(messages.at(-1).content);
          expect(await tools.search_source.execute({ query: "tenggat" })).toContain("Tenggat");
          return { text: "Tenggat tercantum di [bagian 1]." };
        },
      }),
    }));
    const chat = (args: string[], jid = user) =>
      command.handleCommand(args, jid, user, mockSock, {} as any, { key: {} });
    try {
      attach("awal.txt", "Proposal lama.\nTenggat 1 Mei.");
      await chat(["Kapan", "tenggat?"]);
      expect(emitted[0]).toContain("Tenggat 1 Mei");
      expect(emitted[0]).toContain("bagian 1");
      attach("baru.txt", "Proposal lama.\nTenggat 15 Mei.");
      await chat(["bandingkan"]);
      expect(emitted[1]).toContain("− Lama [bagian 1]: Tenggat 1 Mei.");
      expect(emitted[1]).toContain("+ Baru [bagian 1]: Tenggat 15 Mei.");
      const saved = (AIConversationService.getInstance().addMessage as any).mock.calls;
      expect(saved[0][2]).not.toContain("Tenggat 1 Mei");
      await chat(["kutipan", "tenggat"]);
      const quote = mockSock.sendMessage.mock.calls.at(-1)[1].text;
      expect(quote).toContain("baru.txt");
      expect(quote).toContain("15 Mei");
      await chat(["kutipan", "tenggat"], "other@g.us");
      expect(mockSock.sendMessage.mock.calls.at(-1)[1].text).not.toContain("15 Mei");
      expect(emitted.length).toBe(2);
      expect(recentSources(key).map(({ name }) => name)).toEqual(["baru.txt", "awal.txt"]);
    } finally {
      clearSources(key);
    }
  });

  it("allows private Nexa follow-ups by default even without a preference record", async () => {
    const user = "123@s.whatsapp.net";
    let prefs: UserPreference | null = null;
    const queue = mock(async () => {});
    const cancel = mock(async () => {});
    Object.assign(command, {
      userPreferenceService: {
        get: async () => prefs,
        queueNexaFollowUp: queue,
        cancelNexaFollowUp: cancel,
      },
    });
    const toolsSeen: boolean[] = [];
    const text = "gimana interview tadi? 🥹";
    mock.module("../src/app/agents/AskAgent.js", () => ({
      createAskAgent: (_route: unknown, _prompt: string, tools: any) => ({
        generate: async () => {
          toolsSeen.push(Boolean(tools.nexa_follow_up));
          await tools.nexa_follow_up?.execute({ hours: 3, text });
          return { text: "semangat yaa" };
        },
      }),
    }));
    const chat = (args: string[], jid = user) =>
      command.handleCommand(args, jid, user, mockSock, {} as any, { key: {} });
    await chat(["aku", "interview"]);
    expect(queue).toHaveBeenCalledWith(user, text, 3);
    prefs = { user, nexaFollowUp: { text, dueAt: new Date() } };
    await chat(["halo"], "group@g.us");
    expect(cancel).not.toHaveBeenCalled();
    prefs.aiPersonalityPreference = "luna";
    await chat(["halo"]);
    expect(cancel).toHaveBeenCalledWith(user);
    expect(toolsSeen).toEqual([true, false, false]);
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it("lets Nexa take a timed break from one sender across chats, then resume", async () => {
    const judge = spyOn(ai, "generateText")
      .mockResolvedValue({ output: { intent: "none" } } as any);
    const users = new Map<string, UserPreference>();
    const clearNexaBreak = mock(async (user: string, until: Date) => {
      const prefs = users.get(user);
      if (prefs?.nexaIgnoreUntil === until) {
        delete prefs.nexaFollowUp;
        delete prefs.nexaIgnoreUntil;
      }
    });
    const set = mock(async (user: string, data: Partial<UserPreference>) => {
      users.set(user, { user, ...data });
    });
    Object.assign(command, {
      userPreferenceService: {
        get: async (user: string) => users.get(user),
        set,
        clearNexaBreak,
      },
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
    expect(users.get("a")!.nexaFollowUp).toMatchObject({
      reunion: "calmed",
      dueAt: new Date(until),
      history: [
        { role: "user", content: "nexa" },
        { role: "assistant", content: "aku mau sendiri dulu" },
      ],
    });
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
    expect(clearNexaBreak).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(2);
    spyOn(Date, "now").mockReturnValue(until);
    await chat("a", "group@g.us");
    expect(clearNexaBreak).toHaveBeenCalledWith("a", new Date(until));
    expect(users.get("a")?.nexaFollowUp).toBeUndefined();
    expect(answer).toHaveBeenCalledTimes(3);
    expect(judge).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("keeps private dialogue for the reunion without tool output or quoted material", async () => {
    const user = "123@s.whatsapp.net";
    spyOn(AIConversationService.getInstance(), "getConversationContext")
      .mockResolvedValue({
        messages: [
          { role: "user", content: "habis main apa?", timestamp: 1 },
          { role: "tool", content: "internal", timestamp: 2 },
          { role: "assistant", content: "tadi kalah catur", timestamp: 3 },
          { role: "user", content: "quoted context + sender message", timestamp: 4 },
        ],
      });
    const set = mock(async (_user: string, _data: Partial<UserPreference>) => {});
    Object.assign(command, {
      userPreferenceService: { get: async () => null, set },
    });
    spyOn(command, "getAICompletion").mockResolvedValue({
      text: "jangan ketawain aku terus dong",
      sentTexts: [],
      nexaBreakMinutes: 45,
    });
    await command.handleCommand(
      ["wkwk", "kalah"], user, user, mockSock, {} as any, { key: {} },
    );
    const draft = set.mock.calls[0][1].nexaFollowUp;
    expect(draft).toMatchObject({
      reunion: "calmed",
      history: [
        { role: "user", content: "habis main apa?" },
        { role: "assistant", content: "tadi kalah catur" },
        { role: "user", content: "wkwk kalah" },
        { role: "assistant", content: "jangan ketawain aku terus dong" },
      ],
    });
    expect(draft).not.toHaveProperty("text");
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
    const preference: UserPreference = {
      user: "a",
      nexaIgnoreUntil: until,
      nexaFollowUp: { dueAt: until, reunion: "calmed" },
    };
    const noteNexaApology = mock(async () => {});
    const clearNexaBreak = mock(async () => {
      delete preference.nexaIgnoreUntil;
      delete preference.nexaFollowUp;
    });
    Object.assign(command, {
      userPreferenceService: {
        get: async () => preference,
        clearNexaBreak,
        noteNexaApology,
      },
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
    const apologies = intent === "coaxing" ? 0 : 1;
    expect(noteNexaApology).toHaveBeenCalledTimes(apologies);
    if (apologies) expect(noteNexaApology).toHaveBeenCalledWith("a", until, text);
    expect(clearNexaBreak).not.toHaveBeenCalled();
    expect(mockSock.sendMessage).not.toHaveBeenCalled();

    random.mockReturnValue(chance - 0.01);
    await chat("maaf ya, ternyata kamu baperan banget wkwk");
    expect(noteNexaApology).toHaveBeenCalledTimes(apologies);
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
    const noteNexaApology = mock(async () => {});
    spyOn(ai, "generateText").mockResolvedValue({ output: { intent: "apology" } } as any);
    const until = new Date(Date.now() + 60_000);
    const clearNexaBreak = mock(async () => {});
    Object.assign(command, {
      userPreferenceService: {
        get: async () => ({ user: "a", nexaIgnoreUntil: until }),
        clearNexaBreak,
        noteNexaApology,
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
    expect(noteNexaApology).toHaveBeenCalledWith("a", until, "maaf");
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

describe("createActivityTimeout & AI timeout defaults", () => {
  it("exports extended timeout defaults", () => {
    expect(NORMAL_TIMEOUT_MS).toBeGreaterThanOrEqual(420_000);
    expect(DEEP_RESEARCH_TIMEOUT_MS).toBeGreaterThanOrEqual(600_000);
    expect(AI_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(180_000);
    expect(DOCUMENT_READ_TIMEOUT_MS).toBeGreaterThanOrEqual(300_000);
  });

  it("resets idle timer on touch() so active work outlives idleTimeoutMs", async () => {
    const watchdog = createActivityTimeout({
      idleTimeoutMs: 60,
      maxTotalTimeoutMs: 500,
    });
    try {
      await new Promise((r) => setTimeout(r, 35));
      watchdog.touch();
      await new Promise((r) => setTimeout(r, 35));
      watchdog.touch();
      await new Promise((r) => setTimeout(r, 35));
      expect(watchdog.signal.aborted).toBe(false);
    } finally {
      watchdog.dispose();
    }
  });

  it("aborts with TimeoutError when idle with no touch()", async () => {
    const watchdog = createActivityTimeout({
      idleTimeoutMs: 40,
      maxTotalTimeoutMs: 500,
    });
    try {
      await new Promise((r) => setTimeout(r, 80));
      expect(watchdog.signal.aborted).toBe(true);
      expect((watchdog.signal.reason as Error)?.name).toBe("TimeoutError");
      expect((watchdog.signal.reason as Error)?.message).toContain("idle timeout");
    } finally {
      watchdog.dispose();
    }
  });

  it("enforces maxTotalTimeoutMs even when touch() is called repeatedly", async () => {
    const watchdog = createActivityTimeout({
      idleTimeoutMs: 100,
      maxTotalTimeoutMs: 80,
    });
    try {
      await new Promise((r) => setTimeout(r, 30));
      watchdog.touch();
      await new Promise((r) => setTimeout(r, 30));
      watchdog.touch();
      await new Promise((r) => setTimeout(r, 60));
      expect(watchdog.signal.aborted).toBe(true);
      expect((watchdog.signal.reason as Error)?.name).toBe("TimeoutError");
      expect((watchdog.signal.reason as Error)?.message).toContain("total timeout");
    } finally {
      watchdog.dispose();
    }
  });

  it("propagates parentSignal abort and stops timers after dispose()", async () => {
    const parent = new AbortController();
    const watchdog = createActivityTimeout({
      idleTimeoutMs: 500,
      maxTotalTimeoutMs: 1_000,
      parentSignal: parent.signal,
    });
    const customReason = new Error("user cancelled");
    parent.abort(customReason);
    expect(watchdog.signal.aborted).toBe(true);
    expect(watchdog.signal.reason).toBe(customReason);
    watchdog.dispose();

    const disposed = createActivityTimeout({
      idleTimeoutMs: 30,
      maxTotalTimeoutMs: 60,
    });
    disposed.dispose();
    await new Promise((r) => setTimeout(r, 80));
    expect(disposed.signal.aborted).toBe(false);
  });
});

describe("AskAICommand mention & reply LID resolution", () => {
  it("replaces @LID tokens inline via applyResolvedMentions", () => {
    const map = new Map([
      [
        "14726124498981",
        {
          jid: "14726124498981@lid",
          id: "14726124498981",
          displayName: "Budi",
          isBot: false,
          isResolved: true,
        },
      ],
      [
        "14726",
        {
          jid: "14726@lid",
          id: "14726",
          displayName: "14726",
          isBot: false,
          isResolved: false,
        },
      ],
    ]);
    expect(applyResolvedMentions("tolong sapa @14726124498981 dan @14726", map)).toBe(
      "tolong sapa @Budi dan @14726",
    );
  });

  it("resolves mentioned LIDs and quoted reply author before sending prompt to AI", async () => {
    clearPushNameCacheForTests();
    rememberPushName(["14726124498981@lid"], "Budi");
    rememberPushName(["555666777@lid"], "Sari");

    const cmd = new AskAICommand();
    let capturedPrompt = "";
    spyOn(cmd, "getAICompletion").mockImplementation(async (history) => {
      capturedPrompt = history[history.length - 1]?.content ?? "";
      return { text: "Halo Budi!", sentTexts: [] };
    });
    spyOn(AIConversationService, "getInstance").mockReturnValue({
      addMessage: mock(async () => {}),
      getConversationContext: async () => ({
        messages: [{ role: "user", content: capturedPrompt }],
      }),
    } as unknown as AIConversationService);
    spyOn(userRoles, "getUserRolesConsideringAlt").mockResolvedValue([]);

    const fakeSock = {
      user: { id: "628000@s.whatsapp.net", lid: "999999@lid" },
      sendMessage: mock(async () => ({ key: { id: "out-1" } })),
      groupMetadata: async () => ({ participants: [] }),
    } as any;

    const msg = {
      key: { id: "in-1", remoteJid: "120363@g.us", participant: "sender@lid" },
      pushName: "Pengirim",
      message: {
        extendedTextMessage: {
          text: "!ai tolong sapa @14726124498981",
          contextInfo: {
            stanzaId: "quoted-1",
            participant: "555666777@lid",
            mentionedJid: ["14726124498981@lid"],
            quotedMessage: {
              conversation: "hai @14726124498981",
            },
          },
        },
      },
    } as any;

    await cmd.handleCommand(
      ["tolong", "sapa", "@14726124498981"],
      "120363@g.us",
      "sender@lid",
      fakeSock,
      {} as any,
      msg,
    );

    expect(capturedPrompt).toContain("by Sari");
    expect(capturedPrompt).toContain("tolong sapa @Budi");
    expect(capturedPrompt).toContain("[Mentioned Users]:");
    expect(capturedPrompt).toContain("- @14726124498981 -> Budi");
    expect(capturedPrompt).toContain("jid: 14726124498981@lid");
  });
});
