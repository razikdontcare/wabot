import { describe, expect, it, mock, spyOn } from "bun:test";
import * as config from "../src/infrastructure/config/config.js";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMediaMessageContent,
  downloadMediaFromMessageOrQuote,
  WHATSAPP_AUDIO_MIMETYPE,
} from "../src/shared/utils/mediaHelper.js";
import {
  convertMp3ToOgg,
  convertVideoToAudio,
  prepareWhatsAppAudio,
  prepareWhatsAppVideo,
  WHATSAPP_AUDIO_FFMPEG_FLAGS,
} from "../src/shared/utils/ffmpeg.js";
import { send_chat_media } from "../src/shared/utils/ai_tools.js";
import { deprecated_DownloaderCommand as CobaltCommand } from "../src/app/commands/CobaltCommand.js";

const hasMediaTools = Boolean(Bun.which("ffmpeg") && Bun.which("ffprobe"));

describe("Baileys media message builders", () => {
  it("checks the visual size of a wrapped sound sticker before downloading", async () => {
    const message = {
      audioStickerMessage: { message: { stickerMessage: { fileLength: 101 } } },
    };
    const socket = {} as Parameters<typeof downloadMediaFromMessageOrQuote>[2];
    for (const content of [
      message,
      { extendedTextMessage: { contextInfo: { quotedMessage: message } } },
    ]) {
      await expect(
        downloadMediaFromMessageOrQuote({ key: {}, message: content }, "123@g.us", socket, ["sticker"], 100),
      ).rejects.toThrow("Ukuran file terlalu besar");
    }
  });

  it("builds image messages with optional caption and viewOnce without fileName", () => {
    const payload = buildMediaMessageContent({
      type: "image",
      media: { url: "./Media/ma_img.png" },
      caption: "hello world",
      viewOnce: true,
    }) as Record<string, unknown>;

    expect(payload).toEqual({
      image: { url: "./Media/ma_img.png" },
      caption: "hello world",
      viewOnce: true,
    });
    expect("fileName" in payload).toBe(false);
  });

  it("builds video, GIF (gifPlayback), and video note (ptv) payloads per Baileys docs", () => {
    const gifPayload = buildMediaMessageContent({
      type: "video",
      media: { url: "./Media/ma_gif.mp4" },
      caption: "hello gif",
      gifPlayback: true,
    }) as Record<string, unknown>;

    expect(gifPayload).toEqual({
      video: { url: "./Media/ma_gif.mp4" },
      caption: "hello gif",
      gifPlayback: true,
    });

    const ptvPayload = buildMediaMessageContent({
      type: "video",
      media: { url: "./Media/ma_note.mp4" },
      ptv: true,
      viewOnce: true,
    }) as Record<string, unknown>;

    expect(ptvPayload).toEqual({
      video: { url: "./Media/ma_note.mp4" },
      ptv: true,
      viewOnce: true,
    });
  });

  it("builds audio messages defaulting to audio/ogg; codecs=opus with ptt/viewOnce and no fileName/caption", () => {
    const payload = buildMediaMessageContent({
      type: "audio",
      media: { url: "./Media/output.ogg" },
      ptt: true,
      viewOnce: true,
    }) as Record<string, unknown>;

    expect(payload).toEqual({
      audio: { url: "./Media/output.ogg" },
      mimetype: "audio/ogg; codecs=opus",
      ptt: true,
      viewOnce: true,
    });
    expect("fileName" in payload).toBe(false);
    expect("caption" in payload).toBe(false);
  });

  it("builds document and sticker messages cleanly", () => {
    const docPayload = buildMediaMessageContent({
      type: "document",
      media: { url: "./Media/report.pdf" },
      mimetype: "application/pdf",
      fileName: "report.pdf",
      caption: "Laporan",
    });

    expect(docPayload).toEqual({
      document: { url: "./Media/report.pdf" },
      mimetype: "application/pdf",
      fileName: "report.pdf",
      caption: "Laporan",
    });

    const stickerPayload = buildMediaMessageContent({
      type: "sticker",
      media: { url: "./Media/sticker.webp" },
      isAnimated: true,
    });

    expect(stickerPayload).toEqual({
      sticker: { url: "./Media/sticker.webp" },
      isAnimated: true,
    });
  });
});

describe("FFmpeg WhatsApp media compliance", () => {
  it("exposes official Baileys libopus/mono/avoid_negative_ts flags", () => {
    expect(WHATSAPP_AUDIO_MIMETYPE).toBe("audio/ogg; codecs=opus");
    expect([...WHATSAPP_AUDIO_FFMPEG_FLAGS]).toEqual([
      "-c:a",
      "libopus",
      "-ac",
      "1",
      "-avoid_negative_ts",
      "make_zero",
    ]);
  });

  it.skipIf(!hasMediaTools)("prepares video with LFE+LFE2 audio as stereo AAC", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wa-video-"));
    const input = join(dir, "input.mov");
    let prepared: Awaited<ReturnType<typeof prepareWhatsAppVideo>>;
    try {
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=s=64x64:d=0.3",
        "-f", "lavfi", "-i", "aevalsrc=sin(440*t)|sin(880*t):c=LFE+LFE2:d=0.3",
        "-c:v", "mpeg4", "-c:a", "pcm_s16le", input,
      ]);
      prepared = await prepareWhatsAppVideo(input);
      if (!prepared) throw new Error("Expected video conversion");
      const probe = JSON.parse(execFileSync("ffprobe", [
        "-v", "error", "-select_streams", "a:0", "-show_entries",
        "stream=codec_name,channel_layout", "-of", "json", prepared.filePath,
      ], { encoding: "utf8" }));
      expect(probe.streams[0]).toMatchObject({ codec_name: "aac", channel_layout: "stereo" });
      expect(await prepareWhatsAppVideo(prepared.filePath)).toBeUndefined();
    } finally {
      await prepared?.cleanup();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasMediaTools)("prepareWhatsAppAudio converts stereo MP3 to mono OGG/Opus and skips already-compliant OGG", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "wa-audio-prep-"));
    const mp3Path = join(workDir, "stereo.mp3");
    let prepared: { filePath: string; size: number; cleanup: () => Promise<void> } | undefined;

    try {
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3",
        "-ac", "2", "-c:a", "libmp3lame", mp3Path,
      ]);

      prepared = await prepareWhatsAppAudio(mp3Path);
      expect(prepared).toBeDefined();
      expect(prepared!.filePath.endsWith(".ogg")).toBe(true);

      const probe = JSON.parse(
        execFileSync("ffprobe", [
          "-v", "error", "-show_entries", "format=format_name:stream=codec_name,channels",
          "-of", "json", prepared!.filePath,
        ], { encoding: "utf8" }),
      );

      expect(probe.format.format_name.split(",")).toContain("ogg");
      expect(probe.streams[0]).toEqual({ codec_name: "opus", channels: 1 });

      // Already-compliant mono OGG/Opus should not be re-encoded
      const secondPass = await prepareWhatsAppAudio(prepared!.filePath);
      expect(secondPass).toBeUndefined();

      await prepared!.cleanup();
      await expect(stat(prepared!.filePath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await prepared?.cleanup().catch(() => {});
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasMediaTools)("convertMp3ToOgg and convertVideoToAudio(ogg) produce mono Opus OGG", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "wa-audio-conv-"));
    const mp3Path = join(workDir, "in.mp3");
    const mp4Path = join(workDir, "in.mp4");
    const out1 = join(workDir, "out1.ogg");
    const out2 = join(workDir, "out2.ogg");

    try {
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "sine=frequency=520:duration=0.25",
        "-ac", "2", "-c:a", "libmp3lame", mp3Path,
      ]);
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=s=64x64:d=0.25",
        "-f", "lavfi", "-i", "sine=frequency=520:duration=0.25",
        "-c:v", "libx264", "-c:a", "aac", "-ac", "2", mp4Path,
      ]);

      const oggFromMp3 = await convertMp3ToOgg(await readFile(mp3Path));
      await writeFile(out1, oggFromMp3);
      const probe1 = JSON.parse(
        execFileSync("ffprobe", [
          "-v", "error", "-show_entries", "format=format_name:stream=codec_name,channels",
          "-of", "json", out1,
        ], { encoding: "utf8" }),
      );
      expect(probe1.format.format_name.split(",")).toContain("ogg");
      expect(probe1.streams[0]).toEqual({ codec_name: "opus", channels: 1 });

      const oggFromVideo = await convertVideoToAudio(await readFile(mp4Path), {
        format: "ogg",
      });
      await writeFile(out2, oggFromVideo);
      const probe2 = JSON.parse(
        execFileSync("ffprobe", [
          "-v", "error", "-show_entries", "format=format_name:stream=codec_name,channels",
          "-of", "json", out2,
        ], { encoding: "utf8" }),
      );
      expect(probe2.format.format_name.split(",")).toContain("ogg");
      expect(probe2.streams[0]).toEqual({ codec_name: "opus", channels: 1 });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});

describe("send_chat_media alignment with Baileys docs", () => {
  it("streams remote image/video/gif/ptv/viewOnce/sticker via { url } without buffering full body", async () => {
    const originalFetch = globalThis.fetch;
    const fetchMethods: string[] = [];
    globalThis.fetch = (async (_input: any, init?: RequestInit) => {
      fetchMethods.push(init?.method || "GET");
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "content-length": "1024",
        },
      });
    }) as typeof fetch;

    const sent: any[] = [];
    const mockSock = {
      sendMessage: mock(async (_jid: string, payload: any) => {
        sent.push(payload);
        return { key: { id: "msg-1" } };
      }),
    } as any;

    try {
      await send_chat_media(
        {
          mediaType: "video",
          url: "https://example.com/clip.mp4",
          caption: "Watch this",
          gifPlayback: true,
          viewOnce: true,
        },
        { jid: "123@s.whatsapp.net", sock: mockSock, msg: {} as any },
      );

      expect(fetchMethods).toEqual(["HEAD"]);
      expect(sent[0]).toEqual({
        video: { url: "https://example.com/clip.mp4" },
        mimetype: "video/mp4",
        caption: "Watch this",
        gifPlayback: true,
        viewOnce: true,
      });
      expect("fileName" in sent[0]).toBe(false);

      await send_chat_media(
        {
          mediaType: "audio",
          url: "https://example.com/voice.ogg",
          mimetype: "audio/ogg; codecs=opus",
          ptt: true,
          caption: "should not appear on audio",
        },
        { jid: "123@s.whatsapp.net", sock: mockSock, msg: {} as any },
      );

      expect(sent[1]).toEqual({
        audio: { url: "https://example.com/voice.ogg" },
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
      });
      expect("caption" in sent[1]).toBe(false);
      expect("fileName" in sent[1]).toBe(false);

      await send_chat_media(
        {
          mediaType: "sticker",
          url: "https://example.com/fun.webp",
          isAnimated: true,
        },
        { jid: "123@s.whatsapp.net", sock: mockSock, msg: {} as any },
      );

      expect(sent[2]).toEqual({
        sticker: { url: "https://example.com/fun.webp" },
        isAnimated: true,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects non-http(s) URLs and oversized HEAD responses", async () => {
    const mockSock = { sendMessage: mock(async () => ({})) } as any;

    await expect(
      send_chat_media(
        { mediaType: "image", url: "file:///etc/passwd" },
        { jid: "123@s.whatsapp.net", sock: mockSock, msg: {} as any },
      ),
    ).rejects.toThrow("Hanya URL http/https");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "content-length": String(50 * 1024 * 1024),
        },
      })) as typeof fetch;

    try {
      await expect(
        send_chat_media(
          { mediaType: "video", url: "https://example.com/huge.mp4" },
          { jid: "123@s.whatsapp.net", sock: mockSock, msg: {} as any },
        ),
      ).rejects.toThrow("terlalu besar");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("CobaltCommand GIF sending", () => {
  it("sets gifPlayback: true when sending GIFs from picker or single response", async () => {
    const cmd = new CobaltCommand();
    const sent: any[] = [];
    const mockSock = {
      sendMessage: mock(async (_jid: string, payload: any) => {
        sent.push(payload);
        return { key: { id: "m-1" } };
      }),
    } as any;

    (cmd as any).getMediaURL = mock(async () => [
      { type: "gif", url: "https://cdn.example.com/anim.mp4" },
    ]);

    const getConfig = spyOn(config, "getCurrentConfig").mockResolvedValue(config.BotConfig);
    try {
      await cmd.handleCommand(
        ["https://example.com/post"],
        "123@s.whatsapp.net",
        "user@s.whatsapp.net",
        mockSock,
        {} as any,
        {} as any,
      );
    } finally {
      getConfig.mockRestore();
    }

    const gifMsg = sent.find((m) => m.video);
    expect(gifMsg).toEqual({
      video: { url: "https://cdn.example.com/anim.mp4" },
      gifPlayback: true,
    });
  });
});
