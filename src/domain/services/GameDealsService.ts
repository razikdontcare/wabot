import axios from "axios";
import NodeCache from "node-cache";
import { log } from "../../infrastructure/config/config.js";

const CHEAPSHARK_API = "https://www.cheapshark.com/api/1.0";
const FALLBACK_USD_IDR = 16200;
export const GAME_DEALS_USER_AGENT = "WhatsAppFunBot/1.0 (+https://razik.id)";
const DEFAULT_REQUEST_HEADERS = {
  "User-Agent": GAME_DEALS_USER_AGENT,
  Accept: "application/json",
};

export interface GameDealItem {
  dealId: string;
  title: string;
  storeName: string;
  salePriceUsd: number;
  normalPriceUsd: number;
  savingsPercent: number;
  metacriticScore: number | null;
  steamRatingPercent: number | null;
  dealUrl: string;
  thumb?: string;
}

interface RawCheapSharkDeal {
  dealID: string;
  title: string;
  storeID: string;
  salePrice: string;
  normalPrice: string;
  savings: string;
  metacriticScore?: string;
  steamRatingPercent?: string;
  thumb?: string;
}

interface RawCheapSharkStore {
  storeID: string;
  storeName: string;
  isActive: number;
}

const dealsCache = new NodeCache({ stdTTL: 300, checkperiod: 60 });
const metaCache = new NodeCache({ stdTTL: 21600, checkperiod: 600 });

async function getStoreMap(): Promise<Map<string, string>> {
  const cached = metaCache.get<Map<string, string>>("stores");
  if (cached) return cached;

  const { data } = await axios.get<RawCheapSharkStore[]>(
    `${CHEAPSHARK_API}/stores`,
    { timeout: 10000, headers: DEFAULT_REQUEST_HEADERS },
  );
  const map = new Map<string, string>();
  for (const store of data) {
    map.set(store.storeID, store.storeName);
  }
  metaCache.set("stores", map, 86400);
  return map;
}

export async function getUsdToIdrRate(): Promise<number> {
  const cached = metaCache.get<number>("usd_idr");
  if (cached) return cached;

  try {
    const { data } = await axios.get<{ rates?: { IDR?: number } }>(
      "https://open.er-api.com/v6/latest/USD",
      { timeout: 8000, headers: DEFAULT_REQUEST_HEADERS },
    );
    const rate = data?.rates?.IDR;
    if (typeof rate === "number" && rate > 1000) {
      metaCache.set("usd_idr", rate, 21600);
      return rate;
    }
  } catch (error) {
    log.warn("Failed to fetch USD/IDR rate for !diskon, using fallback:", error);
  }
  return FALLBACK_USD_IDR;
}

export async function searchGameDeals(
  query?: string,
  limit = 7,
): Promise<{ deals: GameDealItem[]; usdIdrRate: number }> {
  const normalizedQuery = (query || "").trim();
  const safeLimit = Math.max(1, Math.min(limit, 15));
  const cacheKey = `deals:${normalizedQuery.toLowerCase()}:${safeLimit}`;

  const [storeMap, usdIdrRate] = await Promise.all([
    getStoreMap(),
    getUsdToIdrRate(),
  ]);

  const cachedDeals = dealsCache.get<GameDealItem[]>(cacheKey);
  if (cachedDeals) {
    return { deals: cachedDeals, usdIdrRate };
  }

  const params: Record<string, string | number> = {
    pageSize: safeLimit,
    onSale: 1,
    sortBy: normalizedQuery ? "Savings" : "Deal Rating",
  };
  if (normalizedQuery) {
    params.title = normalizedQuery;
  } else {
    params.lowerPrice = 0.01;
    params.AAA = 0;
  }

  const { data } = await axios.get<RawCheapSharkDeal[]>(
    `${CHEAPSHARK_API}/deals`,
    { params, timeout: 12000, headers: DEFAULT_REQUEST_HEADERS },
  );

  const deals: GameDealItem[] = (Array.isArray(data) ? data : [])
    .slice(0, safeLimit)
    .map((raw) => {
      const sale = Number.parseFloat(raw.salePrice) || 0;
      const normal = Number.parseFloat(raw.normalPrice) || sale;
      const savings = Math.round(Number.parseFloat(raw.savings) || 0);
      const metacritic = Number.parseInt(raw.metacriticScore || "0", 10);
      const steamRating = Number.parseInt(raw.steamRatingPercent || "0", 10);

      return {
        dealId: raw.dealID,
        title: raw.title,
        storeName: storeMap.get(raw.storeID) || `Store #${raw.storeID}`,
        salePriceUsd: sale,
        normalPriceUsd: normal,
        savingsPercent: savings,
        metacriticScore: metacritic > 0 ? metacritic : null,
        steamRatingPercent: steamRating > 0 ? steamRating : null,
        dealUrl: `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(raw.dealID)}`,
        thumb: raw.thumb,
      };
    });

  dealsCache.set(cacheKey, deals);
  return { deals, usdIdrRate };
}

function formatIdr(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString("id-ID")}`;
}

export function formatGameDealsMessage(
  deals: GameDealItem[],
  usdIdrRate: number,
  query?: string,
): string {
  if (deals.length === 0) {
    return query
      ? `🎮 Tidak ditemukan diskon aktif untuk *"${query}"* saat ini.`
      : "🎮 Tidak ada data promo game saat ini.";
  }

  const title = query
    ? `🏷️ *Diskon Game: "${query}"*`
    : "🏷️ *Top Diskon Game PC Hari Ini*";

  const lines = [title, ""];
  deals.forEach((deal, idx) => {
    const idrEst = formatIdr(deal.salePriceUsd * usdIdrRate);
    const scoreParts: string[] = [];
    if (deal.steamRatingPercent) scoreParts.push(`Steam ${deal.steamRatingPercent}%`);
    if (deal.metacriticScore) scoreParts.push(`MC ${deal.metacriticScore}`);
    const scoreText = scoreParts.length > 0 ? ` | ⭐ ${scoreParts.join(" • ")}` : "";

    lines.push(
      `*${idx + 1}. ${deal.title}* (-${deal.savingsPercent}%)`,
      `   💰 *$${deal.salePriceUsd.toFixed(2)}* (~${idrEst}) ~\$${deal.normalPriceUsd.toFixed(2)}~`,
      `   🏪 ${deal.storeName}${scoreText}`,
      `   🔗 ${deal.dealUrl}`,
      "",
    );
  });

  lines.push(
    `_Estimasi kurs 1 USD ≈ ${formatIdr(usdIdrRate)} • Sumber: CheapShark_`,
  );
  return lines.join("\n");
}
