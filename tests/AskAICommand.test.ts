import { describe, expect, it, mock, spyOn, beforeEach } from "bun:test";
import { AskAICommand } from "../src/app/commands/AskAICommand.js";

describe("AskAICommand Feedback", () => {
  let command: AskAICommand;
  let mockSock: any;

  beforeEach(() => {
    command = new AskAICommand();
    mockSock = {
      sendMessage: mock(async () => ({ key: { id: "status-msg" } })),
    };
  });

  it("should send status message when tools are called", async () => {
    const previousSumopodKey = process.env.SUMOPOD_API_KEY;
    process.env.SUMOPOD_API_KEY = "test-sumopod-key";

    // Mock the global bot client
    (globalThis as any).__botClient = {
        getAIProviderRoute: () => ({ provider: "sumopod", modelId: "glm-5.3-flash" })
    };

    try {
      // Let's assume we can mock the agent generation
      mock.module("../src/app/agents/AskAgent.js", () => {
          return {
              createAskAgent: () => ({
                  generate: async ({ onStepFinish }: any) => {
                      // Simulate a tool call step
                      await onStepFinish({
                          toolCalls: [{ toolName: "web_search" }],
                          text: "Thinking..."
                      });
                      return { text: "Final answer" };
                  }
              })
          };
      });

      await (command as any).getAICompletion(
          [{ role: "user", content: "hello" }],
          "user@s.whatsapp.net",
          "Test User",
          "", // groupContext
          "jid@g.us",
          mockSock,
          { pushName: "Test User" } as any
      );

      // Should have sent the initial status message
      expect(mockSock.sendMessage).toHaveBeenCalled();
      const calls = mockSock.sendMessage.mock.calls;
      const statusCall = calls.find((c: any) => c[1].text?.includes("AI sedang bekerja") && c[1].text?.includes("Web Search"));
      expect(statusCall).toBeDefined();
    } finally {
      if (previousSumopodKey === undefined) {
        delete process.env.SUMOPOD_API_KEY;
      } else {
        process.env.SUMOPOD_API_KEY = previousSumopodKey;
      }
    }
  });
});
