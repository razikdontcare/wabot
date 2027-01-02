import { beforeEach, describe, expect, it } from "bun:test";
import sharp from "sharp";
import {
  buildCoverPngFromBuffer,
  buildStickerPackMessageContent,
  clearAllStickerPackSessionsForTests,
  clearStickerPackSession,
  createStickerPackSession,
  extractEmojis,
  getStickerPackSession,
} from "../src/app/handlers/stickerPackSessions.js";
import { parseExtractRange } from "../src/app/commands/StickerPackCommand.js";

describe("Feature A: Native Sticker Pack & Sound Pack", () => {
  beforeEach(() => {
    clearAllStickerPackSessionsForTests();
  });

  it("isolates sessions per chat and supports PN/LID owner lookup and cleanup", () => {
    createStickerPackSession({
      jid: "group1@g.us",
      userIds: ["628111@s.whatsapp.net", "9111@lid"],
      packName: "Kucing Lucu",
      publisher: "Tester",
    });

    expect(getStickerPackSession("group1@g.us", "9111:3@lid")?.packName).toBe("Kucing Lucu");
    expect(getStickerPackSession("group2@g.us", "628111@s.whatsapp.net")).toBeNull();
    expect(getStickerPackSession("group1@g.us", "628999@s.whatsapp.net")).toBeNull();

    expect(clearStickerPackSession("group1@g.us", "628111@s.whatsapp.net")).toBe(true);
    expect(getStickerPackSession("group1@g.us", "9111@lid")).toBeNull();
  });

  it("emits stickerPack for silent packs and audioStickerPack when any item carries sound", async () => {
    const webp = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 200, b: 0, alpha: 1 } },
    })
      .webp()
      .toBuffer();
    const cover = await buildCoverPngFromBuffer(webp);
    expect(cover.length).toBeGreaterThan(0);

    const meta = await sharp(cover).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(512);

    const silentSession = createStickerPackSession({
      jid: "1@s.whatsapp.net",
      userIds: ["1@s.whatsapp.net"],
      packName: "Silent",
      publisher: "Bot",
    });
    silentSession.items.push({ data: webp, isAnimated: false, emojis: ["😺"] });
    const silentPayload = buildStickerPackMessageContent(silentSession, cover) as Record<string, unknown>;
    expect("stickerPack" in silentPayload).toBe(true);
    expect("audioStickerPack" in silentPayload).toBe(false);

    silentSession.items.push({
      data: webp,
      sound: Buffer.from("opus-dummy"),
      isAnimated: true,
      emojis: ["🔊"],
    });
    const soundPayload = buildStickerPackMessageContent(silentSession, cover) as Record<string, unknown>;
    expect("audioStickerPack" in soundPayload).toBe(true);
    expect("stickerPack" in soundPayload).toBe(false);
  });

  it("extracts up to 3 unique emojis and defaults when none present", () => {
    expect(extractEmojis("halo tanpa emoji")).toEqual(["✨"]);
    expect(extractEmojis("🔥 😂 🔥 🎉 ❤️")).toEqual(["🔥", "😂", "🎉"]);
  });

  it("validates and caps extract ranges safely (max 10 per call)", () => {
    expect(parseExtractRange(undefined, 20)).toEqual([1, 2, 3, 4, 5]);
    expect(parseExtractRange(undefined, 3)).toEqual([1, 2, 3]);
    expect(parseExtractRange("4", 10)).toEqual([4]);
    expect(parseExtractRange("11", 10)).toBeNull();
    expect(parseExtractRange("2-25", 30)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(parseExtractRange("5-2", 10)).toBeNull();
    expect(parseExtractRange("abc", 10)).toBeNull();
  });
});
