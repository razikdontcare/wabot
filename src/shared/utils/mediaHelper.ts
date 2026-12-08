import { downloadMediaMessage, proto, WAMessage } from "baileys";
import { log } from "../../infrastructure/config/config.js";
import { isAdminConsideringAlt } from "./userRoles.js";
import { WebSocketInfo } from "../types/types.js";

export const DEFAULT_MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB

export type ExtractedMediaKind =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "sticker";

export interface ExtractedMediaSource {
  kind: ExtractedMediaKind;
  buffer: Buffer;
  mimetype: string;
  fileName?: string;
  caption?: string;
  ptt?: boolean;
  seconds?: number;
  isQuoted: boolean;
}

export interface QuotedContextInfo {
  text: string;
  participant?: string;
  stanzaId?: string;
  quotedMessage?: proto.IMessage;
}

export function getContextInfo(
  msg: proto.IWebMessageInfo,
): proto.IContextInfo | null | undefined {
  const m = msg.message;
  if (!m) return undefined;
  return (
    m.extendedTextMessage?.contextInfo ??
    m.imageMessage?.contextInfo ??
    m.videoMessage?.contextInfo ??
    m.audioMessage?.contextInfo ??
    m.documentMessage?.contextInfo ??
    m.documentWithCaptionMessage?.message?.documentMessage?.contextInfo
  );
}

export function extractPlainTextFromMessage(
  message?: proto.IMessage | null,
): string {
  if (!message) return "";
  if (message.conversation) return message.conversation;
  if (message.extendedTextMessage?.text) return message.extendedTextMessage.text;
  if (message.imageMessage?.caption) return message.imageMessage.caption;
  if (message.videoMessage?.caption) return message.videoMessage.caption;
  if (message.documentMessage?.caption) return message.documentMessage.caption;
  if (message.documentWithCaptionMessage?.message?.documentMessage?.caption) {
    return message.documentWithCaptionMessage.message.documentMessage.caption;
  }
  if (message.ephemeralMessage?.message) {
    return extractPlainTextFromMessage(message.ephemeralMessage.message);
  }
  if (message.viewOnceMessage?.message) {
    return extractPlainTextFromMessage(message.viewOnceMessage.message);
  }
  if (message.viewOnceMessageV2?.message) {
    return extractPlainTextFromMessage(message.viewOnceMessageV2.message);
  }
  return "";
}

export function getQuotedContext(
  msg: proto.IWebMessageInfo,
): QuotedContextInfo | null {
  const ctx = getContextInfo(msg);
  if (!ctx?.quotedMessage) return null;
  return {
    text: extractPlainTextFromMessage(ctx.quotedMessage).trim(),
    participant: ctx.participant ?? undefined,
    stanzaId: ctx.stanzaId ?? undefined,
    quotedMessage: ctx.quotedMessage,
  };
}

function unwrapMessageContainer(
  message?: proto.IMessage | null,
): proto.IMessage | null {
  let current = message ?? null;
  for (let i = 0; i < 4 && current; i++) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }
  return current;
}

function detectMediaMeta(
  message: proto.IMessage | null,
  allowedKinds: ExtractedMediaKind[],
): {
  kind: ExtractedMediaKind;
  mimetype: string;
  fileName?: string;
  caption?: string;
  ptt?: boolean;
  seconds?: number;
  fileLength?: number;
} | null {
  const unwrapped = unwrapMessageContainer(message);
  if (!unwrapped) return null;

  if (allowedKinds.includes("image") && unwrapped.imageMessage) {
    return {
      kind: "image",
      mimetype: unwrapped.imageMessage.mimetype || "image/jpeg",
      caption: unwrapped.imageMessage.caption || undefined,
      fileLength: Number(unwrapped.imageMessage.fileLength || 0) || undefined,
    };
  }
  if (allowedKinds.includes("video") && unwrapped.videoMessage) {
    return {
      kind: "video",
      mimetype: unwrapped.videoMessage.mimetype || "video/mp4",
      caption: unwrapped.videoMessage.caption || undefined,
      seconds: unwrapped.videoMessage.seconds || undefined,
      fileLength: Number(unwrapped.videoMessage.fileLength || 0) || undefined,
    };
  }
  if (allowedKinds.includes("audio") && unwrapped.audioMessage) {
    return {
      kind: "audio",
      mimetype: unwrapped.audioMessage.mimetype || "audio/ogg; codecs=opus",
      ptt: Boolean(unwrapped.audioMessage.ptt),
      seconds: unwrapped.audioMessage.seconds || undefined,
      fileLength: Number(unwrapped.audioMessage.fileLength || 0) || undefined,
    };
  }
  if (allowedKinds.includes("sticker") && unwrapped.stickerMessage) {
    return {
      kind: "sticker",
      mimetype: unwrapped.stickerMessage.mimetype || "image/webp",
      fileLength: Number(unwrapped.stickerMessage.fileLength || 0) || undefined,
    };
  }
  if (allowedKinds.includes("document") && unwrapped.documentMessage) {
    return {
      kind: "document",
      mimetype:
        unwrapped.documentMessage.mimetype || "application/octet-stream",
      fileName: unwrapped.documentMessage.fileName || undefined,
      caption: unwrapped.documentMessage.caption || undefined,
      fileLength:
        Number(unwrapped.documentMessage.fileLength || 0) || undefined,
    };
  }
  return null;
}

export async function downloadMediaFromMessageOrQuote(
  msg: proto.IWebMessageInfo,
  jid: string,
  sock: WebSocketInfo,
  allowedKinds: ExtractedMediaKind[],
  maxBytes = DEFAULT_MAX_MEDIA_BYTES,
): Promise<ExtractedMediaSource | null> {
  // Prefer direct attachment on current message first, then quoted message
  const directMeta = detectMediaMeta(msg.message ?? null, allowedKinds);
  let targetMsg: proto.IWebMessageInfo | null = null;
  let meta = directMeta;
  let isQuoted = false;

  if (directMeta) {
    targetMsg = msg;
  } else {
    const ctx = getContextInfo(msg);
    const quotedMessage = ctx?.quotedMessage ?? null;
    const quotedMeta = detectMediaMeta(quotedMessage, allowedKinds);
    if (quotedMeta && quotedMessage) {
      meta = quotedMeta;
      isQuoted = true;
      targetMsg = {
        key: {
          remoteJid: jid,
          fromMe: !ctx?.participant,
          id: ctx?.stanzaId || "",
          participant: ctx?.participant || undefined,
        },
        message: unwrapMessageContainer(quotedMessage) ?? quotedMessage,
      };
    }
  }

  if (!targetMsg || !meta) return null;

  if (meta.fileLength && meta.fileLength > maxBytes) {
    throw new Error(
      `Ukuran file terlalu besar (maksimal ${Math.round(maxBytes / (1024 * 1024))} MB).`,
    );
  }

  const downloaded = await downloadMediaMessage(
    targetMsg as WAMessage,
    "buffer",
    {},
    {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      logger: log as any,
      reuploadRequest: sock.updateMediaMessage,
    },
  );

  if (!downloaded || !Buffer.isBuffer(downloaded)) {
    throw new Error("Gagal mengunduh media dari WhatsApp.");
  }

  if (downloaded.length > maxBytes) {
    throw new Error(
      `Ukuran file terlalu besar (${(downloaded.length / (1024 * 1024)).toFixed(1)} MB, maksimal ${Math.round(maxBytes / (1024 * 1024))} MB).`,
    );
  }

  return {
    kind: meta.kind,
    buffer: downloaded,
    mimetype: meta.mimetype,
    fileName: meta.fileName,
    caption: meta.caption,
    ptt: meta.ptt,
    seconds: meta.seconds,
    isQuoted,
  };
}

export async function isGroupAdminOrBotAdmin(
  sock: WebSocketInfo,
  jid: string,
  user: string,
  msg?: proto.IWebMessageInfo,
): Promise<boolean> {
  const isBotAdmin = await isAdminConsideringAlt(user, msg);
  if (isBotAdmin) return true;
  if (!jid.endsWith("@g.us")) return false;

  try {
    const metadata = await sock.groupMetadata(jid);
    const candidateIds = new Set<string>([user]);
    const alt =
      (msg?.key as { participantAlt?: string; remoteJidAlt?: string } | undefined)
        ?.participantAlt;
    if (alt) candidateIds.add(alt);

    const normalize = (id?: string | null) =>
      id ? id.replace(/:[^@]+@/, "@").toLowerCase() : "";
    const normalizedCandidates = new Set(
      [...candidateIds].map(normalize).filter(Boolean),
    );

    return metadata.participants.some((p) => {
      if (p.admin !== "admin" && p.admin !== "superadmin") return false;
      const pId = normalize(p.id);
      const pLid = normalize((p as { lid?: string }).lid);
      const pPhone = normalize((p as { phoneNumber?: string }).phoneNumber);
      return (
        normalizedCandidates.has(pId) ||
        (pLid && normalizedCandidates.has(pLid)) ||
        (pPhone && normalizedCandidates.has(pPhone))
      );
    });
  } catch (error) {
    log.warn("Failed to inspect groupMetadata for admin check:", error);
    return false;
  }
}
