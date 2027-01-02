import { beforeEach, describe, expect, it } from "bun:test";
import type { AnyMessageContent } from "baileys";
import { buildFormNativeFlow } from "../node_modules/baileys/lib/Utils/form-message.js";
import { sendReplyButtons } from "../src/shared/utils/interactiveHelper.js";
import {
  buildCommandFromFormAnswers,
  clearInteractiveRouterStateForTests,
  handleInteractiveResponse,
  registerPendingDownloadUrl,
} from "../src/app/handlers/interactiveRouter.js";
import {
  clearPendingAudioSourcesForTests,
  getPendingAudioSource,
  rememberPendingAudioSource,
  takePendingAudioSource,
} from "../src/app/commands/AudioFxCommand.js";
import {
  clearYtsChatCacheForTests,
  getLatestChatYtsResults,
  setLatestChatYtsResults,
} from "../src/app/commands/YTSearchCommand.js";
import { buildSahamRangeButtons } from "../src/app/commands/SahamCommand.js";
import {
  CommandHandler,
  HELP_QUICK_ACTIONS,
  isInteractiveMenuOpener,
} from "../src/app/handlers/CommandHandler.js";
import type { CommandRegistry } from "../src/domain/services/CommandRegistryService.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";

function createFakeSock(failFirst = false) {
  const sent: AnyMessageContent[] = [];
  let calls = 0;
  const sock = {
    readMessages: async () => {},
    sendPresenceUpdate: async () => {},
    sendMessage: async (_jid: string, content: AnyMessageContent) => {
      calls++;
      if (failFirst && calls === 1) throw new Error("Simulated send failure");
      sent.push(content);
      return { key: { id: `m-${calls}` } };
    },
  } as unknown as WebSocketInfo;
  return { sock, sent };
}

describe("Interactive UI batch 2 (8 commands)", () => {
  beforeEach(() => {
    clearInteractiveRouterStateForTests();
    clearPendingAudioSourcesForTests();
    clearYtsChatCacheForTests();
  });

  it("sendReplyButtons supports image headers and preserves the image on fallback", async () => {
    const img = Buffer.from("fake-png");
    const ok = createFakeSock(false);
    await sendReplyButtons(ok.sock, "123@g.us", {
      image: img,
      body: "Grafik BBCA",
      buttons: [{ id: "cmd:saham BBCA 3m", text: "📊 3M" }],
    });
    const okPayload = ok.sent[0] as { replyButtons: { header?: { image?: Buffer } } };
    expect(okPayload.replyButtons.header?.image).toBe(img);

    const fb = createFakeSock(true);
    await sendReplyButtons(fb.sock, "123@g.us", {
      image: img,
      body: "Grafik BBCA",
      buttons: [{ id: "cmd:saham BBCA 3m", text: "📊 3M" }],
      fallbackText: "Fallback caption",
    });
    expect(fb.sent[0]).toEqual({ image: img, caption: "Fallback caption" });
  });

  it("translates dl_request, cekresi_track, and kurs_convert forms cleanly", () => {
    expect(
      buildCommandFromFormAnswers("dl_request", {
        url: "https://vt.tiktok.com/abc/",
        mode: "audio",
        extra: "curl_ua",
      }),
    ).toBe("dl audio --curl-ua https://vt.tiktok.com/abc/");
    expect(
      buildCommandFromFormAnswers("dl_request", {
        url: "ftp://example.com/file",
        mode: "video",
      }),
    ).toBeNull();
    expect(
      buildCommandFromFormAnswers("cekresi_track", {
        courier: "spx",
        resi: "SPXID 12345",
      }),
    ).toBe("cekresi spx SPXID12345");
    expect(
      buildCommandFromFormAnswers("kurs_convert", {
        from: "usd",
        to: "idr",
        amount: "50",
      }),
    ).toBe("kurs 50 USD IDR");
  });

  it("validates all 3 new Baileys interactive forms via buildFormNativeFlow", () => {
    const dlForm = buildFormNativeFlow({
      button: "Buka Form Download",
      steps: [
        { type: "text", label: "Link media", fields: [{ id: "url", label: "URL (http/https)", required: true }] },
        {
          type: "choice",
          id: "mode",
          label: "Pilih format",
          default: "video",
          options: [
            { id: "video", title: "🎬 Video (MP4)" },
            { id: "audio", title: "🎵 Audio (OGG/Opus)" },
            { id: "doc_video", title: "📄 Video sebagai Dokumen" },
            { id: "doc_audio", title: "📄 Audio sebagai Dokumen (MP3)" },
          ],
        },
        {
          type: "pills",
          id: "extra",
          label: "Opsi TikTok (opsional)",
          default: "default",
          options: [
            { id: "default", title: "Normal" },
            { id: "curl_ua", title: "Mode curl-ua" },
          ],
        },
      ],
    });
    const resiForm = buildFormNativeFlow({
      button: "Isi Form Cek Resi",
      steps: [
        {
          type: "choice",
          id: "courier",
          label: "Pilih kurir",
          default: "spx",
          allowCustomAnswer: true,
          options: [{ id: "spx", title: "Shopee Express (SPX)" }],
        },
        { type: "text", label: "Nomor resi", fields: [{ id: "resi", label: "Masukkan nomor resi (tanpa spasi)", required: true }] },
      ],
    });
    const kursForm = buildFormNativeFlow({
      button: "Buka Form Kurs",
      steps: [
        {
          type: "choice",
          id: "from",
          label: "Dari mata uang",
          default: "USD",
          allowCustomAnswer: true,
          options: [
            { id: "USD", title: "USD (Dolar AS)" },
            { id: "IDR", title: "IDR (Rupiah)" },
          ],
        },
        {
          type: "choice",
          id: "to",
          label: "Ke mata uang",
          default: "IDR",
          allowCustomAnswer: true,
          options: [
            { id: "IDR", title: "IDR (Rupiah)" },
            { id: "USD", title: "USD (Dolar AS)" },
          ],
        },
        { type: "text", label: "Nominal", fields: [{ id: "amount", label: "Jumlah (contoh: 50, 100k, 2jt)", required: true, default: "1" }] },
      ],
    });
    expect(dlForm.buttons?.[0]?.name).toBe("form_message");
    expect(resiForm.buttons?.[0]?.name).toBe("form_message");
    expect(kursForm.buttons?.[0]?.name).toBe("form_message");
  });

  it("enforces owner+chat binding and single-use tokens for dl:<token>:<mode>", async () => {
    const handled: string[] = [];
    const fakeHandler = {
      handleCommand: async (text: string) => {
        handled.push(text);
      },
    } as unknown as CommandHandler;
    const { sock, sent } = createFakeSock(false);

    const token = registerPendingDownloadUrl({
      jid: "g@g.us",
      userIds: ["628111@s.whatsapp.net", "9111@lid"],
      url: "https://vt.tiktok.com/test/",
    });

    const tap = {
      key: { remoteJid: "g@g.us", id: "t1" },
      message: {
        templateButtonReplyMessage: {
          selectedId: `dl:${token}:audio`,
          selectedDisplayText: "Audio",
        },
      },
    };

    await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "stranger@s.whatsapp.net", tap);
    expect(handled).toHaveLength(0);
    expect(String((sent[0] as { text: string }).text)).toContain("Hanya pengguna");

    await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "9111@lid", tap);
    expect(handled).toHaveLength(1);
    expect(handled[0]?.endsWith("dl audio https://vt.tiktok.com/test/")).toBe(true);

    // Single-use: second click is rejected
    await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "628111@s.whatsapp.net", tap);
    expect(handled).toHaveLength(1);
  });

  it("caches and consumes pending AudioFX media reference per PN/LID user", () => {
    const sourceMsg = { key: { id: "audio-src-1" }, message: { audioMessage: {} } };
    rememberPendingAudioSource("g@g.us", ["628111@s.whatsapp.net", "9111@lid"], sourceMsg);

    expect(getPendingAudioSource("g@g.us", ["stranger@s.whatsapp.net"])).toBeNull();
    // Non-destructive read allows trying multiple effects from the same list menu
    expect(getPendingAudioSource("g@g.us", ["9111:4@lid"])?.key?.id).toBe("audio-src-1");
    expect(getPendingAudioSource("g@g.us", ["628111@s.whatsapp.net"])?.key?.id).toBe("audio-src-1");

    expect(takePendingAudioSource("g@g.us", ["stranger@s.whatsapp.net"])).toBeNull();
    expect(takePendingAudioSource("g@g.us", ["9111:4@lid"])?.key?.id).toBe("audio-src-1");
    expect(takePendingAudioSource("g@g.us", ["628111@s.whatsapp.net"])).toBeNull();
  });

  it("caches YTSearch results at chat level for group members", () => {
    const videos = [{ title: "Song A", url: "https://youtu.be/aaa" }];
    setLatestChatYtsResults("g@g.us", videos);
    expect(getLatestChatYtsResults("g@g.us")).toEqual(videos);
    expect(getLatestChatYtsResults("other@g.us")).toBeUndefined();
  });

  it("bypasses cooldown for interactive menu openers and explicit bypassCooldown continuations", async () => {
    expect(isInteractiveMenuOpener("downloader", [])).toBe(true);
    expect(isInteractiveMenuOpener("downloader", ["form"])).toBe(true);
    expect(isInteractiveMenuOpener("downloader", ["https://example.com"])).toBe(false);
    expect(isInteractiveMenuOpener("audiofx", [])).toBe(true);
    expect(isInteractiveMenuOpener("audiofx", ["nightcore"])).toBe(false);
    expect(isInteractiveMenuOpener("tix", ["form"])).toBe(true);
    expect(isInteractiveMenuOpener("tix", ["film", "@jakarta"])).toBe(false);

    let runs = 0;
    const dlInfo = {
      name: "downloader",
      aliases: ["dl"],
      description: "DL",
      helpText: "Help",
      category: "utility" as const,
      source: "builtin" as const,
      enabled: true,
      disabled: false,
      cooldown: 60_000,
      commandClass: class {
        async handleCommand() {
          runs++;
        }
      },
    };
    const registry: CommandRegistry = {
      initialize: async () => {},
      listSync: () => [dlInfo],
      getSync: (name: string) => (name === "downloader" || name === "dl" ? dlInfo : undefined),
      create: async () => { throw new Error("unused"); },
      updateCustom: async () => { throw new Error("unused"); },
      updateBuiltin: async () => { throw new Error("unused"); },
      removeCustom: async () => {},
      resetBuiltin: async () => { throw new Error("unused"); },
      upsertBuiltin: async () => { throw new Error("unused"); },
      reloadBuiltins: async () => { throw new Error("unused"); },
    };
    const handler = new CommandHandler(
      { getSession: async () => null } as never,
      undefined,
      { registry, sessionCleanupIntervalMs: 0 },
    );
    await handler.waitForInitialization();
    const { sock } = createFakeSock(false);

    // Opening form twice doesn't trigger cooldown
    await handler.handleCommand("!dl form", "g@g.us", "u@s.whatsapp.net", sock, { key: {} });
    await handler.handleCommand("!dl form", "g@g.us", "u@s.whatsapp.net", sock, { key: {} });
    // Real execution runs, then interactive continuation with bypassCooldown still runs
    await handler.handleCommand("!dl https://vt.tiktok.com/1/", "g@g.us", "u@s.whatsapp.net", sock, { key: {} });
    await handler.handleCommand(
      "!dl https://vt.tiktok.com/2/",
      "g@g.us",
      "u@s.whatsapp.net",
      sock,
      { key: {} },
      { bypassCooldown: true },
    );
    expect(runs).toBe(4);
  });

  it("builds 3 Saham quick-range buttons excluding active range and preserving market hint", () => {
    const buttons = buildSahamRangeButtons("BBCA", "1m", "id");
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.id)).toEqual([
      "cmd:saham BBCA 1w --id",
      "cmd:saham BBCA 3m --id",
      "cmd:saham BBCA 1y --id",
    ]);
  });

  it("CommandHandler !help <cmd> attaches quick-run buttons only for enabled mapped commands", async () => {
    const diskonInfo = {
      name: "diskon",
      aliases: [],
      description: "Diskon game",
      helpText: "Cara pakai diskon",
      category: "utility" as const,
      source: "builtin" as const,
      enabled: true,
      disabled: false,
    };
    const disabledGempa = {
      name: "gempa",
      aliases: [],
      description: "Info gempa",
      helpText: "Cara pakai gempa",
      category: "utility" as const,
      source: "builtin" as const,
      enabled: false,
      disabled: true,
    };
    const registry: CommandRegistry = {
      initialize: async () => {},
      listSync: () => [diskonInfo, disabledGempa],
      getSync: (name: string) =>
        name === "diskon" ? diskonInfo : name === "gempa" ? disabledGempa : undefined,
      create: async () => { throw new Error("unused"); },
      updateCustom: async () => { throw new Error("unused"); },
      updateBuiltin: async () => { throw new Error("unused"); },
      removeCustom: async () => {},
      resetBuiltin: async () => { throw new Error("unused"); },
      upsertBuiltin: async () => { throw new Error("unused"); },
      reloadBuiltins: async () => { throw new Error("unused"); },
    };

    const handler = new CommandHandler(
      { getSession: async () => null } as never,
      undefined,
      { registry, sessionCleanupIntervalMs: 0 },
    );
    await handler.waitForInitialization();
    const { sock, sent } = createFakeSock(false);

    await handler.handleCommand("!help diskon", "g@g.us", "u@s.whatsapp.net", sock, { key: {} });
    const diskonMsg = sent[0] as { replyButtons: { buttons: Array<{ id: string }> } };
    expect(diskonMsg.replyButtons.buttons.map((b) => b.id)).toEqual(
      HELP_QUICK_ACTIONS.diskon.map((b) => b.id),
    );

    await handler.handleCommand("!help gempa", "g@g.us", "u@s.whatsapp.net", sock, { key: {} });
    expect("replyButtons" in (sent[1] as object)).toBe(false);
    expect("text" in (sent[1] as object)).toBe(true);
  });
});
