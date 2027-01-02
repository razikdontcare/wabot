import {
  downloadMediaMessage,
  normalizeMessageContent,
  type AnyMessageContent,
  type proto,
  type StickerPackSticker,
  type WAMessage,
} from "baileys";
import NodeCache from "node-cache";
import type { Logger } from "pino";
import sharp from "sharp";
import { getCurrentConfig, log } from "../../infrastructure/config/config.js";
import type { WebSocketInfo } from "../../shared/types/types.js";
import { MAX_STICKER_BYTES } from "../../shared/utils/stickerLimits.js";
import { resolveSourceModule } from "../../shared/utils/sourcePaths.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";
import { WorkerPool } from "../../shared/utils/WorkerPool.js";

export const STICKER_PACK_TTL_SECONDS = 10 * 60;
export const MIN_PACK_STICKERS = 1;
export const MAX_PACK_STICKERS = 30;
export const MAX_PACK_ITEM_BYTES = 16 * 1024 * 1024; // 16 MB source cap
export const MAX_PACK_TOTAL_BYTES = 30 * 1024 * 1024; // 30 MB in-memory pack cap
export const MAX_PACK_SOUND_BYTES = 256 * 1024; // WhatsApp/Baileys pack sticker sound cap
export const MAX_PACK_EMOJIS_PER_STICKER = 3;

export interface StickerPackItem {
  data: Buffer;
  sound?: Buffer;
  isAnimated: boolean;
  emojis: string[];
}

export interface StickerPackSession {
  jid: string;
  ownerIds: string[];
  packName: string;
  publisher: string;
  description?: string;
  useCrop: boolean;
  cover?: Buffer;
  items: StickerPackItem[];
  totalBytes: number;
}

const sessions = new NodeCache({
  stdTTL: STICKER_PACK_TTL_SECONDS,
  checkperiod: 60,
  useClones: false,
});

function normalizeId(id: string): string {
  return id.replace(/:[^@]+@/, "@").toLowerCase();
}

function sessionKey(jid: string, userId: string): string {
  return `${jid}:${normalizeId(userId)}`;
}

function findSessionEntry(
  jid: string,
  userIds: string[],
): { key: string; session: StickerPackSession } | null {
  for (const id of userIds) {
    const key = sessionKey(jid, id);
    const hit = sessions.get<StickerPackSession>(key);
    if (hit) return { key, session: hit };
  }
  return null;
}

export function getStickerPackSession(
  jid: string,
  user: string,
  msg?: proto.IWebMessageInfo,
): StickerPackSession | null {
  const userIds = getEffectiveUserIds(user, msg);
  return findSessionEntry(jid, userIds)?.session ?? null;
}

export function createStickerPackSession(input: {
  jid: string;
  userIds: string[];
  packName: string;
  publisher: string;
  description?: string;
  useCrop?: boolean;
}): StickerPackSession {
  const ownerIds = Array.from(
    new Set(input.userIds.map(normalizeId).filter(Boolean)),
  );
  const session: StickerPackSession = {
    jid: input.jid,
    ownerIds,
    packName: input.packName.trim().slice(0, 128) || "Sticker Pack",
    publisher: input.publisher.trim().slice(0, 128) || "Bot",
    description: input.description?.trim().slice(0, 256) || undefined,
    useCrop: Boolean(input.useCrop),
    items: [],
    totalBytes: 0,
  };
  for (const id of ownerIds) {
    sessions.set(sessionKey(input.jid, id), session);
  }
  return session;
}

export function touchStickerPackSession(session: StickerPackSession): void {
  for (const id of session.ownerIds) {
    sessions.set(sessionKey(session.jid, id), session);
  }
}

export function clearStickerPackSession(
  jid: string,
  user: string,
  msg?: proto.IWebMessageInfo,
): boolean {
  const userIds = getEffectiveUserIds(user, msg);
  const found = findSessionEntry(jid, userIds);
  if (!found) return false;
  for (const id of found.session.ownerIds) {
    sessions.del(sessionKey(jid, id));
  }
  return true;
}

export function clearAllStickerPackSessionsForTests(): void {
  sessions.flushAll();
}

export function buildCoverPngFromBuffer(input: Buffer): Promise<Buffer> {
  return sharp(input, { pages: 1 })
    .resize(512, 512, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
}

export function buildStickerPackMessageContent(
  session: StickerPackSession,
  coverPng: Buffer,
): AnyMessageContent {
  const stickers: StickerPackSticker[] = session.items.map((item) => ({
    data: item.data,
    emojis: item.emojis.slice(0, MAX_PACK_EMOJIS_PER_STICKER),
    ...(item.sound ? { audio: item.sound } : {}),
  }));

  const hasSound = session.items.some((item) => Boolean(item.sound));
  const pack = {
    name: session.packName,
    publisher: session.publisher,
    ...(session.description ? { description: session.description } : {}),
    cover: coverPng,
    stickers,
  };

  return hasSound ? { audioStickerPack: pack } : { stickerPack: pack };
}

export interface AddMediaResult {
  ok: boolean;
  message: string;
  item?: StickerPackItem;
}

function resolveTargetMediaMessage(
  msg: proto.IWebMessageInfo,
  jid: string,
): { target: proto.IWebMessageInfo; content: proto.IMessage } | null {
  const direct = normalizeMessageContent(msg.message);
  if (
    direct?.stickerMessage ||
    direct?.audioStickerMessage ||
    direct?.imageMessage ||
    direct?.videoMessage
  ) {
    return { target: msg, content: direct };
  }

  const ctx =
    direct?.extendedTextMessage?.contextInfo ??
    direct?.imageMessage?.contextInfo ??
    direct?.videoMessage?.contextInfo ??
    direct?.stickerMessage?.contextInfo;
  const quoted = normalizeMessageContent(ctx?.quotedMessage);
  if (
    quoted &&
    (quoted.stickerMessage ||
      quoted.audioStickerMessage ||
      quoted.imageMessage ||
      quoted.videoMessage)
  ) {
    return {
      target: {
        key: {
          remoteJid: jid,
          fromMe: !ctx?.participant,
          id: ctx?.stanzaId || "",
          participant: ctx?.participant || undefined,
        },
        message: quoted,
      },
      content: quoted,
    };
  }

  return null;
}

export function extractEmojis(raw: string): string[] {
  const matches = raw.match(/\p{Extended_Pictographic}(?:\u200d\p{Extended_Pictographic})*/gu);
  if (!matches || matches.length === 0) return ["✨"];
  return Array.from(new Set(matches)).slice(0, MAX_PACK_EMOJIS_PER_STICKER);
}

export async function addMediaToStickerPack(
  sock: WebSocketInfo,
  jid: string,
  session: StickerPackSession,
  msg: proto.IWebMessageInfo,
  options: { includeAudio?: boolean; useCrop?: boolean; emojis?: string[] } = {},
): Promise<AddMediaResult> {
  if (session.items.length >= MAX_PACK_STICKERS) {
    return {
      ok: false,
      message: `Pack sudah penuh (maksimal ${MAX_PACK_STICKERS} stiker). Kirim pack dengan *done*!`,
    };
  }

  const resolved = resolveTargetMediaMessage(msg, jid);
  if (!resolved) {
    return {
      ok: false,
      message: "Tidak ditemukan stiker, gambar, atau video pada pesan ini / pesan yang di-reply.",
    };
  }

  const { target, content } = resolved;
  const workerPool = WorkerPool.getInstance();
  const processorPath = resolveSourceModule(
    "shared",
    "utils",
    "stickerProcessor.ts",
  );

  let stickerBuffer: Buffer;
  let soundBuffer: Buffer | undefined;
  let isAnimated = false;
  const emojis =
    options.emojis && options.emojis.length > 0 ? options.emojis : ["✨"];
  const useCrop = options.useCrop ?? session.useCrop;

  try {
    const soundStickerInner = content.audioStickerMessage?.message?.stickerMessage;
    const stickerMeta = content.stickerMessage ?? soundStickerInner;

    if (stickerMeta) {
      const downloadTarget: proto.IWebMessageInfo = soundStickerInner
        ? { key: target.key, message: { stickerMessage: soundStickerInner } }
        : target;
      const downloaded = await downloadMediaMessage(
        downloadTarget as WAMessage,
        "buffer",
        {},
        {
          logger: log as unknown as Logger,
          reuploadRequest: sock.updateMediaMessage,
        },
      );
      if (!downloaded || !Buffer.isBuffer(downloaded)) {
        return { ok: false, message: "Gagal mengunduh stiker dari WhatsApp." };
      }
      if (downloaded.length > MAX_PACK_ITEM_BYTES) {
        return { ok: false, message: "Ukuran stiker melebihi batas 16 MB." };
      }

      isAnimated = Boolean(stickerMeta.isAnimated);
      stickerBuffer = downloaded;

      if (stickerMeta.audioMessage) {
        try {
          const audioMsg: proto.IWebMessageInfo = {
            key: target.key,
            message: { audioMessage: stickerMeta.audioMessage },
          };
          const audioDl = await downloadMediaMessage(
            audioMsg as WAMessage,
            "buffer",
            {},
            {
              logger: log as unknown as Logger,
              reuploadRequest: sock.updateMediaMessage,
            },
          );
          if (
            audioDl &&
            Buffer.isBuffer(audioDl) &&
            audioDl.length > 0 &&
            audioDl.length <= MAX_PACK_SOUND_BYTES
          ) {
            soundBuffer = audioDl;
          }
        } catch (audioErr) {
          log.warn("Failed to download embedded sound from audioStickerMessage:", audioErr);
        }
      }
    } else if (content.imageMessage) {
      const downloaded = await downloadMediaMessage(
        target as WAMessage,
        "buffer",
        {},
        {
          logger: log as unknown as Logger,
          reuploadRequest: sock.updateMediaMessage,
        },
      );
      if (!downloaded || !Buffer.isBuffer(downloaded)) {
        return { ok: false, message: "Gagal mengunduh gambar dari WhatsApp." };
      }
      if (downloaded.length > MAX_PACK_ITEM_BYTES) {
        return { ok: false, message: "Ukuran gambar melebihi batas 16 MB." };
      }
      const rawWebp = await workerPool.run<Uint8Array>(
        processorPath,
        "createSticker",
        [new Uint8Array(downloaded), useCrop],
      );
      stickerBuffer = Buffer.from(rawWebp);
      isAnimated = false;
    } else if (content.videoMessage) {
      const downloaded = await downloadMediaMessage(
        target as WAMessage,
        "buffer",
        {},
        {
          logger: log as unknown as Logger,
          reuploadRequest: sock.updateMediaMessage,
        },
      );
      if (!downloaded || !Buffer.isBuffer(downloaded)) {
        return { ok: false, message: "Gagal mengunduh video dari WhatsApp." };
      }
      if (downloaded.length > MAX_PACK_ITEM_BYTES) {
        return { ok: false, message: "Ukuran video melebihi batas 16 MB." };
      }

      const isGif =
        Boolean(content.videoMessage.gifPlayback) ||
        Boolean(content.videoMessage.mimetype?.toLowerCase().includes("gif"));
      const mediaInput = new Uint8Array(downloaded);

      if (options.includeAudio) {
        const extracted = await workerPool.run<Uint8Array | null>(
          processorPath,
          "extractStickerAudio",
          [mediaInput],
        );
        if (extracted?.length) {
          if (extracted.length > MAX_PACK_SOUND_BYTES) {
            return {
              ok: false,
              message: `Audio stiker terlalu besar (${Math.round(extracted.length / 1024)} KB, maks. 256 KB untuk sticker pack). Potong video lebih pendek ya!`,
            };
          }
          soundBuffer = Buffer.from(extracted);
        }
      }

      const rawWebp = await workerPool.run<Uint8Array>(
        processorPath,
        "createAnimatedSticker",
        [mediaInput, useCrop, isGif ? "gif" : "mp4"],
      );
      stickerBuffer = Buffer.from(rawWebp);
      isAnimated = true;
    } else {
      return { ok: false, message: "Jenis media tidak didukung untuk sticker pack." };
    }

    if (stickerBuffer.length > MAX_STICKER_BYTES) {
      return {
        ok: false,
        message: `Stiker hasil kompresi masih melebihi batas WhatsApp (${Math.round(stickerBuffer.length / 1024)} KB > 950 KB).`,
      };
    }

    const addedBytes = stickerBuffer.length + (soundBuffer?.length ?? 0);
    if (session.totalBytes + addedBytes > MAX_PACK_TOTAL_BYTES) {
      return {
        ok: false,
        message: `Total ukuran pack melebihi batas memori (30 MB). Selesaikan pack sekarang dengan *done*!`,
      };
    }

    const item: StickerPackItem = {
      data: stickerBuffer,
      ...(soundBuffer ? { sound: soundBuffer } : {}),
      isAnimated,
      emojis,
    };
    session.items.push(item);
    session.totalBytes += addedBytes;
    touchStickerPackSession(session);

    const soundTag = soundBuffer ? " + 🔊 audio" : "";
    const animTag = isAnimated ? " (animasi)" : "";
    return {
      ok: true,
      item,
      message: `Stiker #${session.items.length}/${MAX_PACK_STICKERS}${animTag}${soundTag} ditambahkan!`,
    };
  } catch (error) {
    log.error("Failed to add media to sticker pack:", error);
    return {
      ok: false,
      message: `Gagal memproses media: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}

export async function handleStickerPackPassiveMedia(
  sock: WebSocketInfo,
  jid: string,
  user: string,
  msg: proto.IWebMessageInfo,
): Promise<boolean> {
  const session = getStickerPackSession(jid, user, msg);
  if (!session) return false;

  const content = normalizeMessageContent(msg.message);
  if (
    !content?.stickerMessage &&
    !content?.audioStickerMessage &&
    !content?.imageMessage &&
    !content?.videoMessage
  ) {
    return false;
  }

  const caption =
    content.imageMessage?.caption || content.videoMessage?.caption || "";
  const cfg = await getCurrentConfig();
  const knownPrefixes = [cfg.prefix, ...cfg.alternativePrefixes].filter(Boolean);
  if (knownPrefixes.some((p) => caption.startsWith(p))) {
    return false;
  }

  const includeAudio = /\B--audio\b/i.test(caption);
  const emojis = caption ? extractEmojis(caption) : ["✨"];
  const result = await addMediaToStickerPack(sock, jid, session, msg, {
    includeAudio,
    emojis,
  });

  const soundCount = session.items.filter((i) => Boolean(i.sound)).length;
  const totalMb = (session.totalBytes / (1024 * 1024)).toFixed(2);
  await sock.sendMessage(jid, {
    text: result.ok
      ? `${cfg.emoji.success} ${result.message}\n📦 *${session.packName}* • ${session.items.length}/${MAX_PACK_STICKERS} (${soundCount} bersuara) • ${totalMb} MB\n_Ketik *${cfg.prefix}stickerpack done* untuk mengirim pack._`
      : `${cfg.emoji.error} ${result.message}`,
  });
  return true;
}
