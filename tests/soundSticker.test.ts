import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it } from "bun:test";
import { type AnyMessageContent, generateWAMessage, proto } from "baileys";
import { BSON } from "mongodb";
import webpmux from "node-webpmux";
import type { WebSocketInfo } from "../src/shared/types/types.js";
import { sendSoundSticker } from "../src/shared/utils/soundSticker.js";
import { addExif, createAnimatedSticker, extractStickerAudio } from "../src/shared/utils/stickerProcessor.js";

function makeVideoFixture(withAudio: boolean): Buffer {
  return execFileSync("ffmpeg", [
    "-v", "error",
    "-f", "lavfi", "-i", "color=blue:size=128x128:rate=10",
    ...(withAudio ? ["-f", "lavfi", "-i", "sine=frequency=440"] : []),
    "-t", withAudio ? "12" : "1",
    "-c:v", "mpeg4",
    "-c:a", "aac",
    "-f", "matroska", "pipe:1",
  ]);
}

it("converts a standalone MP3 to a sticker audio track", async () => {
  const mp3 = execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "sine=frequency=880", "-t", "1",
    "-f", "mp3", "pipe:1",
  ]);
  const sound = await extractStickerAudio(mp3);
  if (!sound) throw new Error("Expected audio in the MP3 fixture");

  const codec = execFileSync("ffprobe", [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name",
    "-of", "csv=p=0", "pipe:0",
  ], { input: sound, encoding: "utf8" });
  expect(codec.trim()).toBe("opus");
});

it("sends sound stickers via Baileys native API and round-trips through BSON", async () => {
  expect(await extractStickerAudio(makeVideoFixture(false))).toBeNull();
  const video = makeVideoFixture(true);
  const sound = await extractStickerAudio(video);
  if (!sound) throw new Error("Expected audio in the video fixture");
  const probe = JSON.parse(execFileSync("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=codec_name,channels,sample_rate",
    "-of", "json", "pipe:0",
  ], { input: sound, encoding: "utf8" }));
  expect(probe.streams).toEqual([{ codec_name: "opus", sample_rate: "48000", channels: 1 }]);

  const hash = createHash("sha256").update(sound).digest("base64");
  const visual = await createAnimatedSticker(video, false, "mkv");
  const tagged = Buffer.from(await addExif(visual, "Pack", "Author", hash));
  const webp = new webpmux.Image();
  await webp.load(tagged);
  expect(webp.hasAnim).toBe(true);
  expect(JSON.parse(webp.exif!.subarray(22).toString())["sound-sha256"]).toBe(hash);

  const originalEncode = proto.Message.encode;
  let capturedJid: string | undefined;
  let capturedContent: AnyMessageContent | undefined;
  const sock = {
    sendMessage: async (jid: string, content: AnyMessageContent) => {
      capturedJid = jid;
      capturedContent = content;
      return undefined;
    },
  };

  await sendSoundSticker(sock as unknown as WebSocketInfo, "456@g.us", tagged, Buffer.from(sound));

  expect(proto.Message.encode).toBe(originalEncode);
  expect(capturedJid).toBe("456@g.us");
  expect(capturedContent).toEqual({
    sticker: tagged,
    sound: Buffer.from(sound),
    isAnimated: true,
  });

  const uploads: string[] = [];
  const generated = await generateWAMessage("456@g.us", capturedContent!, {
    userJid: "123@s.whatsapp.net",
    upload: async (path, { mediaType }) => {
      expect((await readFile(path)).length).toBeGreaterThan(0);
      uploads.push(mediaType);
      return { mediaUrl: `https://mmg.whatsapp.net/${mediaType}`, directPath: `/${mediaType}` };
    },
  });

  expect(uploads.sort()).toEqual(["audio", "sticker"]);
  if (!generated.message) throw new Error("Expected a generated WAMessage payload");
  const sent = proto.Message.encode(generated.message).finish();
  const saved = BSON.deserialize(BSON.serialize({ message: generated.message }), { promoteBuffers: true });
  expect(proto.Message.encode(saved.message).finish()).toEqual(sent);

  const decodedSticker = proto.Message.decode(sent).audioStickerMessage?.message?.stickerMessage;
  const audioMetadata = decodedSticker?.audioMessage;
  expect(decodedSticker?.isAnimated).toBe(true);
  expect(decodedSticker?.directPath).toBe("/sticker");
  expect(audioMetadata?.mimetype).toBe("audio/ogg; codecs=opus");
  expect(audioMetadata?.seconds).toBe(10);
  expect(Buffer.from(audioMetadata!.fileSha256!).toString("base64")).toBe(hash);
}, 15_000);

it("compresses detailed video before tagging silent and sound stickers", async () => {
  const video = execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=512x512:rate=10,noise=alls=40:allf=t",
    "-t", "2", "-c:v", "mpeg4", "-q:v", "2", "-f", "matroska", "pipe:1",
  ], { maxBuffer: 8 * 1024 * 1024 });
  const visual = await createAnimatedSticker(video, true, "mkv");
  for (const hash of [undefined, "sound-hash"]) {
    const tagged = await addExif(visual, "Pack", "Author", hash);
    expect(tagged.length).toBeLessThanOrEqual(950_000);
    const image = new webpmux.Image();
    await image.load(Buffer.from(tagged));
    expect(image.hasAnim).toBe(true);
    expect(image.frames.length).toBeLessThan(20);
  }
}, 30000);
