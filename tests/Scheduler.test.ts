import { describe, expect, it, mock, spyOn } from "bun:test";
import * as node_cron from "node-cron";

// Mock node-cron before importing scheduler
mock.module("node-cron", () => ({
    default: {
        schedule: mock((cronStr: string, task: Function) => {
            (globalThis as any).lastCronTask = task;
            return { start: () => {} };
        })
    }
}));

// Mock other dependencies
mock.module("../src/infrastructure/config/mongo.js", () => ({
    getMongoClient: async () => ({})
}));

mock.module("../src/domain/services/ReminderService.js", () => ({
    ReminderService: {
        getInstance: async () => ({
            getUpcoming: async () => [{ 
                _id: "1", 
                userId: "user@s.whatsapp.net", 
                message: "Test",
                scheduledTime: new Date()
            }],
            markDelivered: async () => {}
        })
    }
}));

import {
  scheduleReminderCheck,
  scheduleNexaFollowUps,
} from "../src/infrastructure/config/scheduler.js";
import { AIConversationService } from "../src/domain/services/AIConversationService.js";
import { UserPreferenceService } from "../src/domain/services/UserPreferenceService.js";
import { isTrackedAIMessageId } from "../src/shared/utils/aiReplyTracker.js";
import { AIProviderRouterService } from "../src/domain/services/AIProviderRouterService.js";
import * as ai from "ai";

it("updates only the matching break's greeting and cancels it on reconciliation", async () => {
  const user = "123@s.whatsapp.net";
  const until = new Date(Date.now() + 5 * 60_000);
  const updateOne = mock(async (_filter: unknown, _update: unknown) => ({}));
  const service = Object.create(UserPreferenceService.prototype);
  Object.defineProperty(service, "collection", { value: { updateOne } });

  const apology = "tadi aku kebablasan bercandanya. aku bakal lebih peka";
  await service.noteNexaApology(user, until, apology);
  expect(updateOne.mock.calls[0][0]).toEqual({
    user,
    nexaIgnoreUntil: until,
    "nexaFollowUp.reunion": { $exists: true },
  });
  expect(updateOne.mock.calls[0][1]).toEqual({
    $set: {
      "nexaFollowUp.reunion": "apology",
      "nexaFollowUp.apology": apology,
    },
    $unset: { "nexaFollowUp.claimedAt": "", "nexaFollowUp.text": "" },
  });
  await service.clearNexaBreak(user, until);
  expect(updateOne).toHaveBeenLastCalledWith(
    { user, nexaIgnoreUntil: until },
    { $unset: { nexaIgnoreUntil: "", nexaFollowUp: "" } },
  );
});

it("delivers a pending Nexa check-in once on the connected socket and records it for replies", async () => {
  const user = "123@s.whatsapp.net";
  const text = "gimana interview tadi?";
  const save = mock(async () => {});
  const sendMessage = mock(async () => ({ key: { id: "nexa-check-in" } }));
  const client = { sock: { ws: { isOpen: false }, sendMessage } };
  const oldClient = (globalThis as any).__botClient;
  (globalThis as any).__botClient = client;
  const history = spyOn(AIConversationService, "getInstance").mockReturnValue({
    addMessage: save,
  } as unknown as AIConversationService);
  const clean = spyOn(UserPreferenceService.prototype, "discardExpiredNexaFollowUps")
    .mockResolvedValue(undefined);
  const claim = spyOn(UserPreferenceService.prototype, "claimNexaFollowUp")
    .mockResolvedValueOnce({ user, nexaFollowUp: { text, dueAt: new Date() } })
    .mockResolvedValue(null);
  const retry = spyOn(UserPreferenceService.prototype, "retryNexaFollowUp")
    .mockResolvedValue(undefined);
  const consume = spyOn(UserPreferenceService.prototype, "consumeNexaFollowUp")
    .mockResolvedValue(true);
  const route = spyOn(AIProviderRouterService.getInstance(), "getRoutedModel")
    .mockReturnValue({ model: {} } as any);
  const generate = spyOn(ai, "generateText");
  try {
    scheduleNexaFollowUps();
    const task = (globalThis as any).lastCronTask;
    scheduleNexaFollowUps();
    expect((globalThis as any).lastCronTask).toBe(task);
    await task();
    expect(claim).not.toHaveBeenCalled();
    client.sock.ws.isOpen = true;
    await Promise.all([task(), task()]);
    expect(clean).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(user, { text });
    expect(isTrackedAIMessageId("nexa-check-in")).toBe(true);
    expect(save).toHaveBeenCalledWith(`${user}:${user}`, "assistant", text);
    expect(retry).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    const failedDraft = { user, nexaFollowUp: { text, dueAt: new Date() } };
    claim.mockResolvedValueOnce(failedDraft);
    sendMessage.mockResolvedValueOnce(undefined as any);
    await task();
    expect(retry).toHaveBeenCalledWith(failedDraft, expect.any(Date));
    expect(save).toHaveBeenCalledTimes(1);

    const turns = [
      { role: "user" as const, content: "ciee kalah main lagi" },
      { role: "assistant" as const, content: "aku lagi ga pengen diledekin" },
    ];
    const apology = "aku salah, tadi harusnya aku nyemangatin kamu";
    const reunion = {
      user,
      nexaFollowUp: { reunion: "apology" as const, history: turns, apology, dueAt: new Date() },
    };
    const greeting = "makasih udah ngerti, sekarang mau nemenin aku main lagi ga? 🥹";
    claim.mockResolvedValueOnce(reunion);
    generate.mockResolvedValueOnce({ text: greeting } as any);
    await task();
    expect(JSON.parse(generate.mock.calls[0][0].prompt as string)).toEqual({
      history: turns, apology, apologized: true,
    });
    expect(sendMessage).toHaveBeenLastCalledWith(user, { text: greeting });
    expect(save).toHaveBeenLastCalledWith(`${user}:${user}`, "assistant", greeting);

    // The sender resumed chatting while the model was writing.
    const calm = { user, nexaFollowUp: { reunion: "calmed" as const, history: turns, dueAt: new Date() } };
    claim.mockResolvedValueOnce(calm);
    consume.mockResolvedValueOnce(false);
    generate.mockResolvedValueOnce({ text: "mau main lagi?" } as any);
    await task();
    expect(JSON.parse(generate.mock.calls[1][0].prompt as string).apologized).toBe(false);
    expect(sendMessage).toHaveBeenCalledTimes(3);

    claim.mockResolvedValueOnce(reunion);
    generate.mockResolvedValueOnce({ text: "   " } as any);
    await task();
    expect(retry).toHaveBeenLastCalledWith(reunion, expect.any(Date));
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    (globalThis as any).__botClient = oldClient;
    history.mockRestore();
    clean.mockRestore();
    claim.mockRestore();
    retry.mockRestore();
    consume.mockRestore();
    route.mockRestore();
    generate.mockRestore();
  }
});

describe("Scheduler Stale Socket Fix", () => {
  it("should use the current socket from BotClient during execution", async () => {
    const mockSock = {
        sendMessage: mock(async () => ({}))
    };
    
    // Set global bot client with current socket
    (globalThis as any).__botClient = {
        sock: mockSock
    };

    // Initialize scheduler
    await scheduleReminderCheck();

    // Run the captured task
    const task = (globalThis as any).lastCronTask;
    expect(task).toBeDefined();
    await task();

    // It should have used mockSock (from globalThis.__botClient.sock)
    expect(mockSock.sendMessage).toHaveBeenCalled();
  });
});
