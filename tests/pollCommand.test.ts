import { beforeEach, describe, expect, it } from "bun:test";
import {
  clearPollCacheForTests,
  parsePollInput,
  rememberLatestPollKey,
  resolveTargetPollKey,
} from "../src/app/commands/PollCommand.js";
import { createCommandCapture } from "../src/shared/utils/commandCapture.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";

describe("Feature G: Dynamic Polls (addPollOption)", () => {
  beforeEach(() => {
    clearPollCacheForTests();
  });

  it("parses single/multi polls, deduplicates options, and enforces bounds", () => {
    const multi = parsePollInput("Makan apa? | Ramen | Sushi | ramen | Bakso");
    expect(multi.parsed).toEqual({
      question: "Makan apa?",
      options: ["Ramen", "Sushi", "Bakso"],
      selectableCount: 0,
    });

    const single = parsePollInput("--single Jam berapa? | 19:00 | 20:00");
    expect(single.parsed?.selectableCount).toBe(1);
    expect(single.parsed?.options).toEqual(["19:00", "20:00"]);

    expect(parsePollInput("Hanya satu | A").error).toBeDefined();
    expect(parsePollInput("Duplikat | A | a").error).toBeDefined();

    const many = parsePollInput(
      `Banyak | ${Array.from({ length: 15 }, (_, i) => `Opsi ${i + 1}`).join(" | ")}`,
    );
    expect(many.parsed?.options).toHaveLength(12);
  });

  it("resolves quoted poll message key first and falls back to latest tracked chat poll", () => {
    rememberLatestPollKey("g@g.us", {
      remoteJid: "g@g.us",
      id: "latest-poll-1",
      fromMe: true,
    });

    // No quote -> uses latest tracked poll
    expect(resolveTargetPollKey("g@g.us", { key: {} })?.id).toBe("latest-poll-1");

    // Quoted pollCreationMessageV6 -> prefers quoted key
    const quotedMsg = {
      key: { remoteJid: "g@g.us", id: "reply-1" },
      message: {
        extendedTextMessage: {
          contextInfo: {
            stanzaId: "quoted-poll-9",
            participant: "628111@s.whatsapp.net",
            quotedMessage: {
              pollCreationMessageV6: { name: "Pertanyaan" },
            } as never,
          },
        },
      },
    };
    expect(resolveTargetPollKey("g@g.us", quotedMsg)?.id).toBe("quoted-poll-9");
  });

  it("commandCapture records polls, interactive bodies, sticker packs, and location requests", async () => {
    let seq = 0;
    const rawSock = {
      sendMessage: async () => ({ key: { id: `x-${++seq}` } }),
      relayMessage: async () => "r",
    } as unknown as WebSocketInfo;

    const capture = createCommandCapture(rawSock);
    await capture.socket.sendMessage("g@g.us", {
      poll: { name: "Vote?", values: ["A", "B"], allowAddOption: true },
    });
    await capture.socket.sendMessage("g@g.us", {
      replyButtons: { body: "Pilih tombol", buttons: [{ id: "1", text: "OK" }] },
    });
    await capture.socket.sendMessage("g@g.us", { requestLocation: true });

    expect(capture.messages.map((m) => m.kind)).toEqual([
      "poll",
      "text",
      "locationRequest",
    ]);
  });
});
