import { normalizeMessageContent, type proto } from "baileys";
import NodeCache from "node-cache";
import { log } from "../../infrastructure/config/config.js";
import type { WebSocketInfo } from "../../shared/types/types.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";

export const LOCATION_REQUEST_TTL_SECONDS = 5 * 60;

export type LocationFeature = "gempa" | "tix";

export interface ExtractedLocation {
  lat: number;
  lon: number;
  name?: string;
  address?: string;
}

export interface PendingLocationRequest {
  feature: LocationFeature;
  jid: string;
  userIds: string[];
  payload?: Record<string, string>;
}

export type LocationCallback = (
  sock: WebSocketInfo,
  jid: string,
  user: string,
  location: ExtractedLocation,
  pending: PendingLocationRequest,
) => Promise<void>;

const pendingRequests = new NodeCache({
  stdTTL: LOCATION_REQUEST_TTL_SECONDS,
  checkperiod: 60,
  useClones: false,
});

const callbacks = new Map<LocationFeature, LocationCallback>();

function normalizeId(id: string): string {
  return id.replace(/:[^@]+@/, "@").toLowerCase();
}

function cacheKey(jid: string, userId: string): string {
  return `${jid}:${normalizeId(userId)}`;
}

function userCacheKey(userId: string): string {
  return `user:${normalizeId(userId)}`;
}

export function registerLocationCallback(
  feature: LocationFeature,
  callback: LocationCallback,
): void {
  callbacks.set(feature, callback);
}

export function clearLocationRepliesForTests(): void {
  pendingRequests.flushAll();
}

export function extractLocationFromMessage(
  msg: proto.IWebMessageInfo,
  options: { includeQuoted?: boolean } = {},
): ExtractedLocation | null {
  const inner = normalizeMessageContent(msg.message);
  if (!inner) return null;

  const readFrom = (content: proto.IMessage | null | undefined): ExtractedLocation | null => {
    if (!content) return null;
    const loc = content.locationMessage ?? content.liveLocationMessage;
    if (!loc) return null;
    const lat = Number(loc.degreesLatitude);
    const lon = Number(loc.degreesLongitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      return null;
    }
    const locExtra = loc as { name?: string | null; address?: string | null };
    return {
      lat,
      lon,
      name: locExtra.name?.trim() || undefined,
      address: locExtra.address?.trim() || undefined,
    };
  };

  const direct = readFrom(inner);
  if (direct) return direct;

  if (options.includeQuoted) {
    const ctx =
      inner.extendedTextMessage?.contextInfo ??
      inner.imageMessage?.contextInfo ??
      inner.videoMessage?.contextInfo;
    const quoted = normalizeMessageContent(ctx?.quotedMessage);
    return readFrom(quoted);
  }

  return null;
}

export async function requestUserLocation(
  sock: WebSocketInfo,
  jid: string,
  user: string,
  msg: proto.IWebMessageInfo | undefined,
  feature: LocationFeature,
  fallbackInstruction: string,
  payload?: Record<string, string>,
): Promise<void> {
  const userIds = Array.from(
    new Set(getEffectiveUserIds(user, msg).map(normalizeId).filter(Boolean)),
  );
  const entry: PendingLocationRequest = {
    feature,
    jid,
    userIds,
    payload,
  };
  for (const id of userIds) {
    pendingRequests.set(cacheKey(jid, id), entry);
    pendingRequests.set(userCacheKey(id), entry);
  }

  // Per Baileys wiki: some clients (e.g. WhatsApp Web) do not render requestLocation.
  // Send it best-effort and always accompany it with clear plain-text fallback instructions.
  try {
    await sock.sendMessage(jid, { requestLocation: true });
  } catch (error) {
    log.debug(
      `requestLocation failed in ${jid}; falling back to instruction text:`,
      error instanceof Error ? error.message : String(error),
    );
  }

  await sock.sendMessage(jid, { text: fallbackInstruction });
}

export async function handlePendingLocationReply(
  sock: WebSocketInfo,
  jid: string,
  user: string,
  msg: proto.IWebMessageInfo,
): Promise<boolean> {
  const location = extractLocationFromMessage(msg, { includeQuoted: false });
  if (!location) return false;

  const senderIds = getEffectiveUserIds(user, msg);
  let pending: PendingLocationRequest | undefined;
  for (const id of senderIds) {
    const hit = pendingRequests.get<PendingLocationRequest>(cacheKey(jid, id));
    if (hit) {
      pending = hit;
      break;
    }
  }
  if (!pending && !jid.endsWith("@g.us")) {
    for (const id of senderIds) {
      const hit = pendingRequests.get<PendingLocationRequest>(userCacheKey(id));
      if (hit) {
        pending = hit;
        break;
      }
    }
  }
  if (!pending) return false;

  // Single-use consumption across all linked PN/LID keys (both origin chat & cross-chat fallback)
  for (const id of pending.userIds) {
    pendingRequests.del(cacheKey(pending.jid, id));
    pendingRequests.del(userCacheKey(id));
  }

  const handler = callbacks.get(pending.feature);
  if (!handler) {
    log.warn(`No location callback registered for feature '${pending.feature}'`);
    return false;
  }

  await handler(sock, jid, user, location, pending);
  return true;
}
