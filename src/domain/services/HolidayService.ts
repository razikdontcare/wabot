import axios from "axios";
import NodeCache from "node-cache";
import { log } from "../../infrastructure/config/config.js";

export interface IndonesianHoliday {
  date: string; // YYYY-MM-DD
  name: string;
  isNationalHoliday: boolean;
}

const holidayCache = new NodeCache({ stdTTL: 86400, checkperiod: 3600 });

const MONTH_NAMES_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const DAY_NAMES_ID = [
  "Minggu",
  "Senin",
  "Selasa",
  "Rabu",
  "Kamis",
  "Jumat",
  "Sabtu",
];

function normalizeIsoDate(raw: string): string | null {
  const match = raw.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return null;
  const [, y, m, d] = match;
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

export function getJakartaTodayIso(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function daysBetweenIsoDates(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

export function formatIndonesianHolidayDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayName = DAY_NAMES_ID[dt.getUTCDay()];
  const monthName = MONTH_NAMES_ID[m - 1] ?? String(m);
  return `${dayName}, ${d} ${monthName} ${y}`;
}

async function fetchFromApiHariLibur(
  year: number,
): Promise<IndonesianHoliday[]> {
  const { data } = await axios.get<
    Array<{
      holiday_date?: string;
      holiday_name?: string;
      is_national_holiday?: boolean;
    }>
  >(`https://api-harilibur.vercel.app/api?year=${year}`, { timeout: 10000 });

  if (!Array.isArray(data)) {
    throw new Error("Invalid response from api-harilibur");
  }

  return data
    .map((item) => {
      const date = item.holiday_date ? normalizeIsoDate(item.holiday_date) : null;
      if (!date || !item.holiday_name) return null;
      return {
        date,
        name: item.holiday_name.trim(),
        isNationalHoliday: item.is_national_holiday !== false,
      };
    })
    .filter((item): item is IndonesianHoliday => item !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchFromDayoffApi(year: number): Promise<IndonesianHoliday[]> {
  const { data } = await axios.get<
    Array<{
      tanggal?: string;
      keterangan?: string;
      is_cuti?: boolean;
    }>
  >(`https://dayoffapi.vercel.app/api?year=${year}`, { timeout: 10000 });

  if (!Array.isArray(data)) {
    throw new Error("Invalid response from dayoffapi");
  }

  return data
    .map((item) => {
      const date = item.tanggal ? normalizeIsoDate(item.tanggal) : null;
      if (!date || !item.keterangan) return null;
      return {
        date,
        name: item.keterangan.trim(),
        isNationalHoliday: !item.is_cuti,
      };
    })
    .filter((item): item is IndonesianHoliday => item !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function fetchIndonesianHolidays(
  year: number,
): Promise<IndonesianHoliday[]> {
  const cacheKey = `holidays:${year}`;
  const cached = holidayCache.get<IndonesianHoliday[]>(cacheKey);
  if (cached) return cached;

  let holidays: IndonesianHoliday[] = [];
  try {
    holidays = await fetchFromApiHariLibur(year);
  } catch (primaryErr) {
    log.warn(`Primary holiday API failed for ${year}, trying fallback:`, primaryErr);
    holidays = await fetchFromDayoffApi(year);
  }

  // Deduplicate by date+name
  const seen = new Set<string>();
  const deduped = holidays.filter((h) => {
    const key = `${h.date}:${h.name.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (deduped.length > 0) {
    holidayCache.set(cacheKey, deduped);
  }
  return deduped;
}

export function formatHolidayResponse(
  holidays: IndonesianHoliday[],
  year: number,
  options?: { monthFilter?: number; upcomingOnly?: boolean; todayIso?: string },
): string {
  const todayIso = options?.todayIso ?? getJakartaTodayIso();
  const nationalOnly = holidays.filter((h) => h.isNationalHoliday);
  const workingList = nationalOnly.length > 0 ? nationalOnly : holidays;

  if (options?.monthFilter) {
    const mStr = String(options.monthFilter).padStart(2, "0");
    const filtered = workingList.filter((h) => h.date.slice(5, 7) === mStr);
    const monthLabel = MONTH_NAMES_ID[options.monthFilter - 1] ?? mStr;
    if (filtered.length === 0) {
      return `📅 Tidak ada hari libur nasional tercatat di bulan *${monthLabel} ${year}*.`;
    }
    const lines = [`📅 *Hari Libur Bulan ${monthLabel} ${year}*`, ""];
    for (const h of filtered) {
      lines.push(`• *${formatIndonesianHolidayDate(h.date)}* — ${h.name}`);
    }
    return lines.join("\n");
  }

  const upcoming = workingList.filter((h) => h.date >= todayIso);
  const nextHoliday = upcoming[0];

  const lines: string[] = [];
  if (options?.upcomingOnly) {
    lines.push(`📅 *Hari Libur Nasional Terdekat (${year})*`);
  } else {
    lines.push(`📅 *Daftar Hari Libur Nasional Indonesia ${year}*`);
  }

  if (nextHoliday) {
    const diff = daysBetweenIsoDates(todayIso, nextHoliday.date);
    const countdown =
      diff === 0
        ? "HARI INI! 🎉"
        : diff === 1
          ? "Besok!"
          : `${diff} hari lagi`;
    lines.push(
      "",
      `⏳ *Libur Berikutnya:* ${nextHoliday.name}`,
      `   📆 ${formatIndonesianHolidayDate(nextHoliday.date)} (*${countdown}*)`,
    );
  }

  const displayList = options?.upcomingOnly ? upcoming.slice(0, 8) : workingList;
  if (displayList.length === 0) {
    lines.push("", "_Tidak ada sisa hari libur di tahun ini._");
    return lines.join("\n");
  }

  lines.push("");
  for (const h of displayList) {
    const passed = h.date < todayIso ? " ✅" : "";
    lines.push(`• *${formatIndonesianHolidayDate(h.date)}* — ${h.name}${passed}`);
  }

  return lines.join("\n");
}
