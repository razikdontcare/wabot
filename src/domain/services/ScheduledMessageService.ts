import type { AnyMessageContent, WAMessageKey } from "baileys";
import { Collection, ObjectId } from "mongodb";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { getActiveMongoClient } from "../../infrastructure/config/mongo.js";
import type { WebSocketInfo } from "../../shared/types/types.js";

export const MIN_SCHEDULE_LEAD_MS = 60_000; // at least 60 seconds in the future
export const MAX_SCHEDULE_LEAD_MS = 30 * 24 * 60 * 60 * 1000; // 30 days cap

export interface ScheduledMessageKey {
  remoteJid?: string | null;
  id?: string | null;
  fromMe?: boolean | null;
  participant?: string | null;
}

export interface ScheduledAnnouncement {
  _id?: ObjectId;
  shortId: string;
  targetJid: string;
  targetName: string;
  messagePreview: string;
  scheduledTime: Date;
  createdBy: string;
  createdAt: Date;
  status: "scheduled" | "cancelled";
  messageKey: ScheduledMessageKey;
}

export interface ScheduleValidationResult {
  ok: boolean;
  reason?: string;
}

export function validateScheduledTime(
  scheduledTime: Date,
  nowMs = Date.now(),
): ScheduleValidationResult {
  if (!(scheduledTime instanceof Date) || Number.isNaN(scheduledTime.getTime())) {
    return { ok: false, reason: "Waktu jadwal tidak valid." };
  }
  const lead = scheduledTime.getTime() - nowMs;
  if (lead < MIN_SCHEDULE_LEAD_MS) {
    return {
      ok: false,
      reason: "Waktu jadwal minimal 1 menit dari sekarang.",
    };
  }
  if (lead > MAX_SCHEDULE_LEAD_MS) {
    return {
      ok: false,
      reason: "Waktu jadwal maksimal 30 hari dari sekarang.",
    };
  }
  return { ok: true };
}

export async function scheduleNativeMessage(
  sock: WebSocketInfo,
  targetJid: string,
  content: AnyMessageContent,
  scheduledTime: Date,
): Promise<{ key: WAMessageKey; scheduledTime: Date }> {
  const check = validateScheduledTime(scheduledTime);
  if (!check.ok) {
    throw new Error(check.reason || "Waktu jadwal tidak valid.");
  }

  const sent = await sock.sendMessage(targetJid, content, {
    scheduledTimestamp: scheduledTime,
  });
  if (!sent?.key) {
    throw new Error("WhatsApp tidak mengembalikan key pesan terjadwal.");
  }
  return { key: sent.key, scheduledTime };
}

export async function cancelNativeMessage(
  sock: WebSocketInfo,
  targetJid: string,
  key: ScheduledMessageKey,
): Promise<{ cancelled: boolean; reason?: string }> {
  if (!key?.id) {
    return { cancelled: false, reason: "Message key tidak lengkap." };
  }
  try {
    await sock.unscheduleMessage(targetJid, key as WAMessageKey);
    return { cancelled: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.warn(`Failed to unschedule native message ${key.id} in ${targetJid}: ${message}`);
    return {
      cancelled: false,
      reason:
        "Pesan tidak lagi ada di memori socket (kemungkinan bot sempat restart setelah penjadwalan).",
    };
  }
}

export function parseScheduleTimestamp(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Support explicit WIB ISO-like format: YYYY-MM-DD HH:mm[:ss]
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (isoMatch) {
    const [, y, m, d, hh = "09", mm = "00", ss = "00"] = isoMatch;
    const candidate = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+07:00`);
    return Number.isNaN(candidate.getTime()) ? null : candidate;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime()) && /\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return parsed;
  }

  return null;
}

function getCollection(
  dbName = BotConfig.sessionName,
): Collection<ScheduledAnnouncement> {
  return getActiveMongoClient()
    .db(dbName)
    .collection<ScheduledAnnouncement>("scheduled_announcements");
}

export class ScheduledAnnouncementStore {
  private readonly dbName: string;
  private indexesEnsured = false;

  constructor(dbName = BotConfig.sessionName) {
    this.dbName = dbName;
  }

  async ensureIndexes(): Promise<void> {
    if (this.indexesEnsured) return;
    this.indexesEnsured = true;
    const col = getCollection(this.dbName);
    await Promise.all([
      col.createIndex({ createdBy: 1, status: 1, scheduledTime: 1 }),
      col.createIndex(
        { scheduledTime: 1 },
        { expireAfterSeconds: 7 * 24 * 60 * 60 },
      ),
    ]).catch((err) =>
      log.warn("Failed to ensure scheduled_announcements indexes:", err),
    );
  }

  async create(
    input: Omit<ScheduledAnnouncement, "_id" | "shortId" | "createdAt" | "status">,
  ): Promise<ScheduledAnnouncement> {
    await this.ensureIndexes();
    const doc: ScheduledAnnouncement = {
      ...input,
      shortId: Math.random().toString(36).slice(2, 8).toUpperCase(),
      createdAt: new Date(),
      status: "scheduled",
    };
    const res = await getCollection(this.dbName).insertOne(doc);
    doc._id = res.insertedId;
    return doc;
  }

  async listActive(limit = 20): Promise<ScheduledAnnouncement[]> {
    return getCollection(this.dbName)
      .find({
        status: "scheduled",
        scheduledTime: { $gt: new Date() },
      })
      .sort({ scheduledTime: 1 })
      .limit(Math.max(1, Math.min(limit, 50)))
      .toArray();
  }

  async findActiveBySelector(
    selector: string,
  ): Promise<ScheduledAnnouncement | null> {
    const active = await this.listActive(50);
    const trimmed = selector.trim();
    if (/^\d+$/.test(trimmed)) {
      const idx = Number.parseInt(trimmed, 10) - 1;
      return active[idx] ?? null;
    }
    const upper = trimmed.toUpperCase();
    return active.find((item) => item.shortId.toUpperCase() === upper) ?? null;
  }

  async markCancelled(id: ObjectId): Promise<boolean> {
    const res = await getCollection(this.dbName).updateOne(
      { _id: id },
      { $set: { status: "cancelled" } },
    );
    return res.modifiedCount > 0;
  }
}
