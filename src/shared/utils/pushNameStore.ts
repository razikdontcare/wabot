import NodeCache from "node-cache";
import { proto, type GroupMetadata } from "baileys";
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
  /** Optional pre-fetched group metadata to avoid repeated groupMetadata calls in batches. */
  groupMetadata?: GroupMetadata | null;
}

export interface ResolvedMention {
  jid: string;
  id: string;
  displayName: string;
  isBot: boolean;
  isResolved: boolean;
}

type SignalRepoWithLidMapping = {
  signalRepository?: {
    lidMapping?: {
      getPNForLID?: (lid: string) => Promise<string | null>;
      getLIDForPN?: (
        pn: string,
      ) => Promise<string | null | Array<{ lid?: string }>>;
    };
  };
};

function jidUserPart(jid: string): string {
  return jid.split("@")[0].split(":")[0];
}

async function lookupLinkedJidViaSignalRepo(
  sock: WebSocketInfo,
  targetJid: string,
): Promise<string | null> {
  const lidMapping = (sock as unknown as SignalRepoWithLidMapping)
    ?.signalRepository?.lidMapping;
  if (!lidMapping) return null;

  try {
    if (targetJid.endsWith("@lid") && typeof lidMapping.getPNForLID === "function") {
      const pn = await lidMapping.getPNForLID(targetJid);
      return typeof pn === "string" && pn.trim() ? pn.trim() : null;
    }
    if (
      targetJid.endsWith("@s.whatsapp.net") &&
      typeof lidMapping.getLIDForPN === "function"
    ) {
      const res = await lidMapping.getLIDForPN(targetJid);
      if (typeof res === "string" && res.trim()) return res.trim();
      if (Array.isArray(res) && typeof res[0]?.lid === "string" && res[0].lid.trim()) {
        return res[0].lid.trim();
      }
    }
  } catch (error) {
    log.debug("pushNameStore lidMapping lookup skipped:", error);
  }
  return null;
}

/**
 * Resolves the best human-readable name for a message sender or mentioned user, prioritizing:
 * 1. BotConfig.name if targeting the bot itself
 * 2. Current message's pushName when targeting the current sender
 * 3. Direct in-memory pushName cache hit on targetJid (LID-first, zero I/O)
 * 4. Local Baileys `signalRepository.lidMapping` bridge (re-checks cache across linked LID/PN)
 * 5. MongoDB `messages` collection (exact quoted message pushName -> latest sender/DM pushName)
 * 6. Group metadata contact notify/name -> phoneNumber (avoiding raw opaque LIDs)
 * 7. Fallback to JID user portion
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

  // 1. Direct in-memory pushName cache (LID-first, instant)
  const cached = getCachedPushName([targetJid]);
  if (cached) return cached;

  // 2. Local signalRepository.lidMapping bridge (hybrid LID <-> PN fallback)
  const linkedJid = await lookupLinkedJidViaSignalRepo(sock, targetJid);
  const candidateIds = Array.from(
    new Set([targetJid, ...(linkedJid ? [linkedJid] : [])]),
  );
  if (linkedJid) {
    const linkedCached = getCachedPushName(candidateIds);
    if (linkedCached) {
      rememberPushName(candidateIds, linkedCached);
      return linkedCached;
    }
  }

  // 3. MongoDB messages lookup (exact quoted message first, then latest message from LID/PN)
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
        rememberPushName([...candidateIds, exactDoc.participant], name);
        return name;
      }
    }

    const userParts = Array.from(
      new Set(
        candidateIds
          .map((id) => normalizeJidKey(id)?.split("@")[0])
          .filter((part): part is string => Boolean(part)),
      ),
    );
    if (userParts.length > 0) {
      const escapedPattern = userParts
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|");
      const idRegex = { $regex: `^(?:${escapedPattern})(:|@)` };
      const recentDoc = await messagesCol.findOne(
        {
          $or: [
            { participant: idRegex },
            { remoteJid: idRegex, fromMe: false },
          ],
          pushName: { $exists: true, $nin: ["", null] },
        },
        {
          sort: { createdAt: -1 },
          projection: { pushName: 1, participant: 1, remoteJid: 1 },
        },
      );
      if (typeof recentDoc?.pushName === "string" && recentDoc.pushName.trim()) {
        const name = recentDoc.pushName.trim();
        rememberPushName(
          [...candidateIds, recentDoc.participant, recentDoc.remoteJid],
          name,
        );
        return name;
      }
    }
  } catch (error) {
    log.debug("pushNameStore Mongo lookup skipped:", error);
  }

  // 4. Group metadata lookup (notify / name / phoneNumber fallback over raw LID)
  let fallbackPhoneNumber: string | null = null;
  if (chatJid.endsWith("@g.us")) {
    try {
      const metadata =
        input.groupMetadata !== undefined
          ? input.groupMetadata
          : await sock.groupMetadata(chatJid);
      const match = metadata?.participants?.find((p) => {
        const extra = p as { lid?: string; phoneNumber?: string };
        return candidateIds.some(
          (cid) =>
            sameUserId(p.id, cid) ||
            sameUserId(extra.lid, cid) ||
            sameUserId(extra.phoneNumber, cid),
        );
      });

      if (match) {
        const extra = match as {
          lid?: string;
          phoneNumber?: string;
          notify?: string;
          name?: string;
        };
        const allIds = [...candidateIds, match.id, extra.lid, extra.phoneNumber];

        // Check in-memory cache again across linked PN/LID identities
        const linkedCached = getCachedPushName(allIds);
        if (linkedCached) {
          rememberPushName(allIds, linkedCached);
          return linkedCached;
        }

        const metaName = extra.notify?.trim() || extra.name?.trim();
        if (metaName) {
          rememberPushName(allIds, metaName);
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

  return fallbackPhoneNumber || jidUserPart(targetJid) || "User";
}

/**
 * Resolves all mentioned JIDs in a single batch, fetching `groupMetadata` at
 * most once when at least one non-bot mention misses the direct cache.
 */
export async function resolveMentionMap(input: {
  mentionedJids: readonly string[];
  chatJid: string;
  currentUserJid: string;
  currentMsg: proto.IWebMessageInfo;
  sock: WebSocketInfo;
}): Promise<Map<string, ResolvedMention>> {
  const { mentionedJids, chatJid, currentUserJid, currentMsg, sock } = input;
  const result = new Map<string, ResolvedMention>();
  if (!mentionedJids.length) return result;

  const botUser = sock.user as { id?: string; lid?: string } | undefined;
  const uniqueJids: string[] = [];
  const seen = new Set<string>();
  for (const raw of mentionedJids) {
    const key = normalizeJidKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueJids.push(raw.trim());
  }

  const needsGroupLookup =
    chatJid.endsWith("@g.us") &&
    uniqueJids.some(
      (jid) =>
        !sameUserId(jid, botUser?.id) &&
        !sameUserId(jid, botUser?.lid) &&
        !getCachedPushName([jid]),
    );

  let groupMetadata: GroupMetadata | null = null;
  if (needsGroupLookup) {
    try {
      groupMetadata = await sock.groupMetadata(chatJid);
    } catch (error) {
      log.debug("resolveMentionMap groupMetadata skipped:", error);
      groupMetadata = null;
    }
  }

  for (const jid of uniqueJids) {
    const id = jidUserPart(jid);
    const isBot =
      sameUserId(jid, botUser?.id) || sameUserId(jid, botUser?.lid);
    const displayName = await resolveSenderDisplayName({
      targetJid: jid,
      chatJid,
      currentUserJid,
      currentMsg,
      sock,
      groupMetadata,
    });
    const isResolved =
      Boolean(displayName) &&
      displayName !== id &&
      displayName !== "User";

    result.set(id, {
      jid,
      id,
      displayName,
      isBot,
      isResolved,
    });
  }

  return result;
}
