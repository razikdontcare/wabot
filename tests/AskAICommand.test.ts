import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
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
    command = new AskAICommand();
    let seq = 0;
    mockSock = {
      sendPresenceUpdate: mock(async () => {}),
      sendMessage: mock(async () => ({ key: { id: `status-msg-${++seq}` } })),
    };
  });

  afterEach(() => {
    clearActiveAIRunsForTests();
    clearTrackedAIMessagesForTests();
    if (originalSumopodKey === undefined) delete process.env.SUMOPOD_API_KEY;
    else process.env.SUMOPOD_API_KEY = originalSumopodKey;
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
      "deepseek-v4.1-flash-1017:tencent",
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
