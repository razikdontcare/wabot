import { describe, expect, test } from "bun:test";
import type { WACallEvent } from "baileys";
import NodeCache from "node-cache";
import {
  buildCallRejectReply,
  createCallAutoRejectHandler,
  type CallRejectSocket,
} from "../src/app/handlers/callAutoReject.js";

function makeCallEvent(overrides: Partial<WACallEvent> = {}): WACallEvent {
  return {
    id: "call-1",
    from: "6281234567890@s.whatsapp.net",
    chatId: "6281234567890@s.whatsapp.net",
    date: new Date(),
    status: "offer",
    offline: false,
    isVideo: false,
    isGroup: false,
    ...overrides,
  };
}

function createFakeSocket(opts?: {
  failReject?: boolean;
  failSend?: boolean;
}) {
  const rejected: Array<{ callId: string; callFrom: string }> = [];
  const sent: Array<{ jid: string; text: string }> = [];

  const sock: CallRejectSocket = {
    async rejectCall(callId, callFrom) {
      if (opts?.failReject) throw new Error("reject failed");
      rejected.push({ callId, callFrom });
    },
    async sendMessage(jid, content) {
      if (opts?.failSend) throw new Error("send failed");
      sent.push({ jid, text: content.text });
      return {};
    },
  };

  return { sock, rejected, sent };
}

describe("callAutoReject handler", () => {
  test("rejects incoming 1:1 voice and video offers and sends polite reply with bot config", async () => {
    const fake = createFakeSocket();
    const handler = createCallAutoRejectHandler({
      handledCallsCache: new NodeCache({ stdTTL: 60 }),
      replyCooldownCache: new NodeCache({ stdTTL: 60 }),
      getConfig: async () => ({ name: "MeowBot", prefix: "!" }),
    });

    await handler(fake.sock, [
      makeCallEvent({
        id: "voice-1",
        from: "6281111111111@s.whatsapp.net",
        isVideo: false,
      }),
      makeCallEvent({
        id: "video-1",
        from: "6282222222222@s.whatsapp.net",
        isVideo: true,
      }),
    ]);

    expect(fake.rejected).toEqual([
      { callId: "voice-1", callFrom: "6281111111111@s.whatsapp.net" },
      { callId: "video-1", callFrom: "6282222222222@s.whatsapp.net" },
    ]);
    expect(fake.sent).toEqual([
      {
        jid: "6281111111111@s.whatsapp.net",
        text: buildCallRejectReply({
          botName: "MeowBot",
          prefix: "!",
          isVideo: false,
        }),
      },
      {
        jid: "6282222222222@s.whatsapp.net",
        text: buildCallRejectReply({
          botName: "MeowBot",
          prefix: "!",
          isVideo: true,
        }),
      },
    ]);
    expect(fake.sent[0].text).toContain("panggilan suara");
    expect(fake.sent[1].text).toContain("panggilan video");
  });

  test("ignores non-offer events and offline catch-up offers", async () => {
    const fake = createFakeSocket();
    const handler = createCallAutoRejectHandler({
      handledCallsCache: new NodeCache({ stdTTL: 60 }),
      replyCooldownCache: new NodeCache({ stdTTL: 60 }),
      getConfig: async () => ({ name: "MeowBot", prefix: "!" }),
    });

    await handler(fake.sock, [
      makeCallEvent({ id: "c1", status: "ringing" }),
      makeCallEvent({ id: "c2", status: "timeout" }),
      makeCallEvent({ id: "c3", status: "terminate" }),
      makeCallEvent({ id: "c4", status: "reject" }),
      makeCallEvent({ id: "c5", status: "offer", offline: true }),
    ]);

    expect(fake.rejected).toEqual([]);
    expect(fake.sent).toEqual([]);
  });

  test("deduplicates same call ID and rate-limits replies for repeated calls from same caller", async () => {
    const fake = createFakeSocket();
    const handler = createCallAutoRejectHandler({
      handledCallsCache: new NodeCache({ stdTTL: 60 }),
      replyCooldownCache: new NodeCache({ stdTTL: 60 }),
      getConfig: async () => ({ name: "MeowBot", prefix: "!" }),
    });

    // Duplicate offer for the same call ID -> only rejected once
    await handler(fake.sock, [
      makeCallEvent({
        id: "dup-1",
        from: "12345@lid",
        callerPn: "6281234567890@s.whatsapp.net",
      }),
      makeCallEvent({
        id: "dup-1",
        from: "12345@lid",
        callerPn: "6281234567890@s.whatsapp.net",
      }),
      // New call from same caller -> rejected too, but polite reply suppressed by cooldown
      makeCallEvent({
        id: "spam-2",
        from: "6281234567890@s.whatsapp.net",
        callerPn: "6281234567890@s.whatsapp.net",
      }),
    ]);

    expect(fake.rejected).toEqual([
      { callId: "dup-1", callFrom: "12345@lid" },
      { callId: "spam-2", callFrom: "6281234567890@s.whatsapp.net" },
    ]);
    expect(fake.sent.length).toBe(1);
    expect(fake.sent[0].jid).toBe("12345@lid");
  });

  test("silently declines group call offers without sending a chat reply", async () => {
    const fake = createFakeSocket();
    const handler = createCallAutoRejectHandler({
      handledCallsCache: new NodeCache({ stdTTL: 60 }),
      replyCooldownCache: new NodeCache({ stdTTL: 60 }),
      getConfig: async () => ({ name: "MeowBot", prefix: "!" }),
    });

    await handler(fake.sock, [
      makeCallEvent({
        id: "group-call-1",
        from: "6289999999999@s.whatsapp.net",
        chatId: "120363000000000000@g.us",
        groupJid: "120363000000000000@g.us",
        isGroup: true,
      }),
    ]);

    expect(fake.rejected).toEqual([
      { callId: "group-call-1", callFrom: "6289999999999@s.whatsapp.net" },
    ]);
    expect(fake.sent).toEqual([]);
  });

  test("swallows rejectCall and sendMessage errors cleanly without crashing", async () => {
    const failRejectFake = createFakeSocket({ failReject: true });
    const handler = createCallAutoRejectHandler({
      handledCallsCache: new NodeCache({ stdTTL: 60 }),
      replyCooldownCache: new NodeCache({ stdTTL: 60 }),
      getConfig: async () => ({ name: "MeowBot", prefix: "!" }),
    });

    await expect(
      handler(failRejectFake.sock, [makeCallEvent({ id: "err-1" })]),
    ).resolves.toBeUndefined();
    expect(failRejectFake.sent).toEqual([]);

    const failSendFake = createFakeSocket({ failSend: true });
    await expect(
      handler(failSendFake.sock, [makeCallEvent({ id: "err-2" })]),
    ).resolves.toBeUndefined();
    expect(failSendFake.rejected).toEqual([
      { callId: "err-2", callFrom: "6281234567890@s.whatsapp.net" },
    ]);
  });
});
