import NodeCache from "node-cache";
import { proto } from "baileys";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { getMongoClient } from "../../infrastructure/config/mongo.js";
import { WebSocketInfo } from "../types/types.js";

const pushNameCache = new NodeCache({ stdTTL: 24 * 60 * 60, checkperiod: 600 });

export function normalizeJidKey(jid?: string | null): string | null {
  if (!jid || typeof jid !== "string") return null;
  const trimmed = jid.trim();
  if (!trimmed || trimmed.endsWith("@g.us") || trimmed === "status@broadcast") {
    return null;
  }
  return trimmed.replace(/:[^@]+@/, "@").toLowerCase();
}

export function rememberPushName(
  jids: Array<string | null | undefined>,
  pushName?: string | null,
): void {
  const cleanName = pushName?.trim();
  if (!cleanName) return;

  for (const raw of jids) {
    const key = normalizeJidKey(raw);
    if (!key) continue;
    pushNameCache.set(key, cleanName);
  }
}

export function getCachedPushName(
  jids: Array<string | null | undefined>,
): string | null {
  for (const raw of jids) {
    const key = normalizeJidKey(raw);
    if (!key) continue;
    const hit = pushNameCache.get<string>(key);
    if (hit) return hit;
  }
  return null;
}

export function clearPushNameCacheForTests(): void {
  pushNameCache.flushAll();
}

function sameUserId(a?: string | null, b?: string | null): boolean {
  const na = normalizeJidKey(a);
  const nb = normalizeJidKey(b);
  return Boolean(na && nb && na === nb);
}

export interface ResolveDisplayNameInput {
  targetJid: string;
  chatJid: string;
  currentUserJid: string;
  currentMsg: proto.IWebMessageInfo;
  sock: WebSocketInfo;
  quotedStanzaId?: string;
  quotedIsFromBot?: boolean;
}

/**
 * Resolves the best human-readable name for a message sender, prioritizing:
 * 1. BotConfig.name if targeting the bot itself
 * 2. Current message's pushName when targeting the current sender
 * 3. In-memory pushName cache (populated from contacts.* & messages.upsert)
 * 4. MongoDB `messages` collection (exact quoted message pushName -> latest sender pushName)
 * 5. Group metadata contact notify/name -> phoneNumber (avoiding raw opaque LIDs)
 * 6. Fallback to JID user portion
 */
export async function resolveSenderDisplayName(
  input: ResolveDisplayNameInput,
): Promise<string> {
  const {
    targetJid,
    chatJid,
    currentUserJid,
    currentMsg,
    sock,
    quotedStanzaId,
    quotedIsFromBot,
  } = input;

  if (quotedIsFromBot) {
    return BotConfig.name;
  }

  const botUser = sock.user as { id?: string; lid?: string } | undefined;
  if (sameUserId(targetJid, botUser?.id) || sameUserId(targetJid, botUser?.lid)) {
    return BotConfig.name;
  }

  const currentKey = currentMsg.key as
    | { participantAlt?: string; remoteJidAlt?: string }
    | undefined;
  const isCurrentSender =
    sameUserId(targetJid, currentUserJid) ||
    sameUserId(targetJid, currentKey?.participantAlt) ||
    sameUserId(targetJid, currentKey?.remoteJidAlt);

  if (isCurrentSender && currentMsg.pushName?.trim()) {
    rememberPushName(
      [currentUserJid, currentKey?.participantAlt, currentKey?.remoteJidAlt],
      currentMsg.pushName,
    );
    return currentMsg.pushName.trim();
  }

  // 1. In-memory pushName cache
  const cached = getCachedPushName([targetJid]);
  if (cached) return cached;

  // 2. MongoDB messages lookup (exact quoted message first, then latest message from participant)
  try {
    const client = await getMongoClient();
    const dbName =
      process.env.NODE_ENV !== "production"
        ? `${BotConfig.sessionName}_dev`
        : BotConfig.sessionName;
    const messagesCol = client.db(dbName).collection("messages");

    if (quotedStanzaId) {
      const exactDoc = await messagesCol.findOne(
        { remoteJid: chatJid, id: quotedStanzaId },
        { projection: { pushName: 1, fromMe: 1, participant: 1 } },
      );
      if (exactDoc?.fromMe) {
        return BotConfig.name;
      }
      if (typeof exactDoc?.pushName === "string" && exactDoc.pushName.trim()) {
        const name = exactDoc.pushName.trim();
        rememberPushName([targetJid, exactDoc.participant], name);
        return name;
      }
    }

    const normalizedTarget = normalizeJidKey(targetJid);
    if (normalizedTarget) {
      const userPart = normalizedTarget.split("@")[0];
      const escaped = userPart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const recentDoc = await messagesCol.findOne(
        {
          participant: { $regex: `^${escaped}(:|@)` },
          pushName: { $exists: true, $nin: ["", null] },
        },
        {
          sort: { createdAt: -1 },
          projection: { pushName: 1, participant: 1 },
        },
      );
      if (typeof recentDoc?.pushName === "string" && recentDoc.pushName.trim()) {
        const name = recentDoc.pushName.trim();
        rememberPushName([targetJid, recentDoc.participant], name);
        return name;
      }
    }
  } catch (error) {
    log.debug("pushNameStore Mongo lookup skipped:", error);
  }

  // 3. Group metadata lookup (notify / name / phoneNumber fallback over raw LID)
  let fallbackPhoneNumber: string | null = null;
  if (chatJid.endsWith("@g.us")) {
    try {
      const metadata = await sock.groupMetadata(chatJid);
      const match = metadata.participants.find((p) => {
        const extra = p as { lid?: string; phoneNumber?: string };
        return (
          sameUserId(p.id, targetJid) ||
          sameUserId(extra.lid, targetJid) ||
          sameUserId(extra.phoneNumber, targetJid)
        );
      });

      if (match) {
        const extra = match as {
          lid?: string;
          phoneNumber?: string;
          notify?: string;
          name?: string;
        };
        const candidateIds = [match.id, extra.lid, extra.phoneNumber];

        // Check in-memory cache again across linked PN/LID identities
        const linkedCached = getCachedPushName(candidateIds);
        if (linkedCached) {
          rememberPushName(candidateIds, linkedCached);
          return linkedCached;
        }

        const metaName = extra.notify?.trim() || extra.name?.trim();
        if (metaName) {
          rememberPushName(candidateIds, metaName);
          return metaName;
        }

        if (extra.phoneNumber) {
          fallbackPhoneNumber = extra.phoneNumber.split("@")[0];
        } else if (match.id && match.id.endsWith("@s.whatsapp.net")) {
          fallbackPhoneNumber = match.id.split("@")[0];
        }
      }
    } catch (error) {
      log.debug("pushNameStore groupMetadata lookup skipped:", error);
    }
  }

  return fallbackPhoneNumber || targetJid.split("@")[0] || "User";
}
