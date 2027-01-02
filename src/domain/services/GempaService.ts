import axios from "axios";
import NodeCache from "node-cache";
import { Collection } from "mongodb";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { getActiveMongoClient } from "../../infrastructure/config/mongo.js";

const BMKG_BASE = "https://data.bmkg.go.id/DataMKG/TEWS";
const BMKG_SHAKEMAP_BASE = "https://static.bmkg.go.id/DataMKG/TEWS";
const USER_AGENT = "Nexa AI/1.0 (+https://razik.id)";

export interface BmkgGempaEntry {
  Tanggal: string;
  Jam: string;
  DateTime: string;
  Coordinates?: string;
  Lintang: string;
  Bujur: string;
  Magnitude: string;
  Kedalaman: string;
  Wilayah: string;
  Potensi?: string;
  Dirasakan?: string;
  Shakemap?: string;
}

interface GempaAlertStateDoc {
  _id: string;
  lastDateTime: string;
  updatedAt: Date;
}

const cache = new NodeCache({ stdTTL: 60, checkperiod: 30 });

async function fetchBmkgJson<T>(endpoint: string): Promise<T> {
  const cached = cache.get<T>(endpoint);
  if (cached) return cached;

  const { data } = await axios.get<T>(`${BMKG_BASE}/${endpoint}`, {
    timeout: 12000,
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  cache.set(endpoint, data);
  return data;
}

export function getShakemapUrl(shakemap?: string): string | null {
  if (!shakemap || !shakemap.trim()) return null;
  const cleaned = shakemap.trim().replace(/^\/+/, "");
  return `${BMKG_SHAKEMAP_BASE}/${cleaned}`;
}

export async function fetchLatestGempa(
  bypassCache = false,
): Promise<BmkgGempaEntry> {
  if (bypassCache) {
    cache.del("autogempa.json");
  }
  const data = await fetchBmkgJson<{ Infogempa?: { gempa?: BmkgGempaEntry } }>(
    "autogempa.json",
  );
  const gempa = data?.Infogempa?.gempa;
  if (!gempa) {
    throw new Error("Data gempa terbaru dari BMKG tidak tersedia.");
  }
  return gempa;
}

export async function fetchRecentGempaList(
  limit = 5,
): Promise<BmkgGempaEntry[]> {
  const data = await fetchBmkgJson<{
    Infogempa?: { gempa?: BmkgGempaEntry[] };
  }>("gempaterkini.json");
  const list = data?.Infogempa?.gempa;
  if (!Array.isArray(list)) {
    throw new Error("Daftar gempa terkini dari BMKG tidak tersedia.");
  }
  return list.slice(0, Math.max(1, Math.min(limit, 15)));
}

export async function fetchFeltGempaList(limit = 5): Promise<BmkgGempaEntry[]> {
  const data = await fetchBmkgJson<{
    Infogempa?: { gempa?: BmkgGempaEntry[] };
  }>("gempadirasakan.json");
  const list = data?.Infogempa?.gempa;
  if (!Array.isArray(list)) {
    throw new Error("Daftar gempa dirasakan dari BMKG tidak tersedia.");
  }
  return list.slice(0, Math.max(1, Math.min(limit, 15)));
}

export async function downloadShakemapBuffer(
  shakemap?: string,
): Promise<Buffer | null> {
  const url = getShakemapUrl(shakemap);
  if (!url) return null;
  try {
    const resp = await axios.get<ArrayBuffer>(url, {
      responseType: "arraybuffer",
      timeout: 12000,
      headers: { "User-Agent": USER_AGENT },
    });
    return Buffer.from(resp.data);
  } catch (error) {
    log.warn(`Failed to download BMKG shakemap from ${url}:`, error);
    return null;
  }
}

import {
  compassDirectionId,
  haversineKm,
  parseBmkgCoordinates,
} from "../../shared/utils/geoHelper.js";

export function describeDistanceProximity(distanceKm: number): string {
  if (distanceKm < 50) return "Sangat dekat (< 50 km)";
  if (distanceKm < 150) return "Dekat (50–150 km)";
  if (distanceKm < 400) return "Menengah (150–400 km)";
  return "Jauh (> 400 km)";
}

export function formatGempaDistanceBlock(
  gempa: BmkgGempaEntry,
  userLat: number,
  userLon: number,
): string | null {
  const epicenter = parseBmkgCoordinates(gempa);
  if (!epicenter) return null;

  const distanceKm = haversineKm(userLat, userLon, epicenter.lat, epicenter.lon);
  if (!Number.isFinite(distanceKm)) return null;

  const direction = compassDirectionId(
    userLat,
    userLon,
    epicenter.lat,
    epicenter.lon,
  );
  const rounded = distanceKm < 10 ? distanceKm.toFixed(1) : Math.round(distanceKm).toLocaleString("id-ID");

  return [
    `📐 *Jarak dari Lokasimu:* ~${rounded} km ke arah *${direction}*`,
    `⚠️ *Kategori Jarak:* ${describeDistanceProximity(distanceKm)}`,
  ].join("\n");
}

export function formatGempaDetail(
  gempa: BmkgGempaEntry,
  options?: { isAlert?: boolean; userCoords?: { lat: number; lon: number } },
): string {
  const header = options?.isAlert
    ? "🚨 *PERINGATAN GEMPA BARU (BMKG)*"
    : "🌋 *INFO GEMPA TERBARU (BMKG)*";

  const lines = [
    header,
    "",
    `📅 *Waktu:* ${gempa.Tanggal}, ${gempa.Jam}`,
    `💥 *Magnitudo:* M ${gempa.Magnitude}`,
    `📏 *Kedalaman:* ${gempa.Kedalaman}`,
    `📍 *Lokasi:* ${gempa.Wilayah}`,
    `🧭 *Koordinat:* ${gempa.Lintang}, ${gempa.Bujur}`,
  ];

  if (options?.userCoords) {
    const distanceBlock = formatGempaDistanceBlock(
      gempa,
      options.userCoords.lat,
      options.userCoords.lon,
    );
    if (distanceBlock) {
      lines.push(distanceBlock);
    }
  }

  if (gempa.Potensi) {
    lines.push(`🌊 *Potensi:* ${gempa.Potensi}`);
  }
  if (gempa.Dirasakan && gempa.Dirasakan !== "-") {
    lines.push(`🫨 *Dirasakan (MMI):* ${gempa.Dirasakan}`);
  }

  if (options?.isAlert) {
    lines.push("", `_Matikan alert grup ini dengan ${BotConfig.prefix}gempa alert off_`);
  } else {
    lines.push("", "_Sumber: BMKG (data.bmkg.go.id)_");
  }

  return lines.join("\n");
}

export function formatGempaList(
  entries: BmkgGempaEntry[],
  title: string,
): string {
  const lines = [`🌋 *${title}*`, ""];
  entries.forEach((g, idx) => {
    lines.push(
      `*${idx + 1}. M ${g.Magnitude}* — ${g.Wilayah}`,
      `   📅 ${g.Tanggal}, ${g.Jam} | 📏 ${g.Kedalaman}`,
    );
    if (g.Dirasakan && g.Dirasakan !== "-") {
      lines.push(`   🫨 Dirasakan: ${g.Dirasakan}`);
    } else if (g.Potensi) {
      lines.push(`   🌊 ${g.Potensi}`);
    }
    lines.push("");
  });
  lines.push("_Sumber: BMKG (data.bmkg.go.id)_");
  return lines.join("\n");
}

const ALERT_STATE_DOC_ID = "bmkg_autogempa_latest";

function getAlertStateCollection(): Collection<GempaAlertStateDoc> {
  return getActiveMongoClient()
    .db(BotConfig.sessionName)
    .collection<GempaAlertStateDoc>("gempa_alert_state");
}

export async function getLastAlertedGempaDateTime(): Promise<string | null> {
  try {
    const doc = await getAlertStateCollection().findOne({
      _id: ALERT_STATE_DOC_ID,
    });
    return doc?.lastDateTime ?? null;
  } catch (error) {
    log.error("Failed to read gempa alert state from MongoDB:", error);
    return null;
  }
}

export async function setLastAlertedGempaDateTime(
  dateTime: string,
): Promise<void> {
  await getAlertStateCollection().updateOne(
    { _id: ALERT_STATE_DOC_ID },
    { $set: { lastDateTime: dateTime, updatedAt: new Date() } },
    { upsert: true },
  );
}
