import type { GamerPowerGiveaway } from "./FreeGamesService.js";
import type { WebSocketInfo } from "../../shared/types/types.js";
import { sendOfferCard } from "../../shared/utils/interactiveHelper.js";

export function parseFreeGamesEndDate(rawEndDate?: string): Date | null {
  if (!rawEndDate || rawEndDate === "N/A") {
    return null;
  }

  const normalized = rawEndDate.trim();
  const match = normalized.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/,
  );

  if (match) {
    const [, year, month, day, hour = "00", minute = "00", second = "00"] =
      match;
    // GamerPower end dates are UTC timestamps without zone suffix.
    const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const fallback = new Date(normalized);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

export function formatFreeGamesEndDateLabel(rawEndDate?: string): string {
  if (!rawEndDate || rawEndDate === "N/A") {
    return "Tidak diketahui";
  }

  const parsedDate = parseFreeGamesEndDate(rawEndDate);
  if (!parsedDate) {
    return rawEndDate.trim();
  }

  const formatted = new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Jakarta",
  }).format(parsedDate);

  return `${formatted} WIB`;
}

export function formatFreeGamesMessage(
  giveaway: GamerPowerGiveaway,
  targetUrl: string,
  options?: { includeOptOutHint?: boolean },
): string {
  const endDate = formatFreeGamesEndDateLabel(giveaway.end_date);
  const worth =
    giveaway.worth && giveaway.worth !== "N/A" ? giveaway.worth : "Gratis";

  const lines = [
    "🎁 *Giveaway Game Baru Terdeteksi!*",
    "",
    `🎮 *${giveaway.title}*`,
    `💰 Worth: ${worth}`,
    `🖥️ Platform: ${giveaway.platforms || "N/A"}`,
    `🧩 Type: ${giveaway.type || "N/A"}`,
    `⏳ Berakhir: ${endDate}`,
    `🔗 Link: ${targetUrl}`,
  ];

  if (options?.includeOptOutHint) {
    lines.push("", "Matikan notifikasi dengan */freegames off*");
  }

  return lines.join("\n");
}

export async function sendFreeGameOffer(
  sock: WebSocketInfo,
  jid: string,
  giveaway: GamerPowerGiveaway,
  targetUrl: string,
  options?: { includeOptOutHint?: boolean },
): Promise<void> {
  const body = formatFreeGamesMessage(giveaway, targetUrl, options);
  const parsedEnd = parseFreeGamesEndDate(giveaway.end_date);
  const expiresAt =
    parsedEnd && parsedEnd.getTime() > Date.now() ? parsedEnd : null;
  const worth =
    giveaway.worth && giveaway.worth !== "N/A" ? `Gratis (Worth ${giveaway.worth})` : "Game Gratis";

  await sendOfferCard(sock, jid, {
    offerTitle: `${giveaway.title} — ${worth}`,
    body,
    footer: `${giveaway.platforms || "PC"} • GamerPower`,
    copyCode: targetUrl,
    copyText: "Salin Link Klaim",
    url: targetUrl,
    urlText: "Klaim Sekarang",
    expiresAt,
    fallbackText: body,
  });
}
