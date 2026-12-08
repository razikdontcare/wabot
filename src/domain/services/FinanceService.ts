import axios from "axios";
import NodeCache from "node-cache";
import {
  escapeXml,
  MONO_FONT_STACK,
  renderSvgToPng,
  SANS_FONT_STACK,
} from "../../shared/utils/svgHelper.js";

const YAHOO_CHART_BASE = "https://query1.finance.yahoo.com/v8/finance/chart";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const chartCache = new NodeCache({ stdTTL: 120, checkperiod: 60 });

export type StockRangeKey = "1w" | "1m" | "3m" | "6m" | "1y" | "ytd";

const RANGE_MAP: Record<StockRangeKey, { range: string; interval: string; label: string }> = {
  "1w": { range: "5d", interval: "1h", label: "1 Minggu" },
  "1m": { range: "1mo", interval: "1d", label: "1 Bulan" },
  "3m": { range: "3mo", interval: "1d", label: "3 Bulan" },
  "6m": { range: "6mo", interval: "1d", label: "6 Bulan" },
  "1y": { range: "1y", interval: "1wk", label: "1 Tahun" },
  ytd: { range: "ytd", interval: "1d", label: "YTD" },
};

const TICKER_ALIASES: Record<string, string> = {
  IHSG: "^JKSE",
  JKSE: "^JKSE",
  LQ45: "^JKLQ45",
  BTC: "BTC-USD",
  BITCOIN: "BTC-USD",
  ETH: "ETH-USD",
  ETHEREUM: "ETH-USD",
  SOL: "SOL-USD",
  BNB: "BNB-USD",
  DOGE: "DOGE-USD",
  XRP: "XRP-USD",
  GOLD: "GC=F",
  EMAS: "GC=F",
  XAU: "GC=F",
  USDIDR: "IDR=X",
  SP500: "^GSPC",
  SPX: "^GSPC",
  NASDAQ: "^IXIC",
  DOW: "^DJI",
};

const KNOWN_US_4LETTER = new Set([
  "AAPL",
  "NVDA",
  "TSLA",
  "MSFT",
  "META",
  "AMZN",
  "GOOG",
  "NFLX",
  "INTC",
  "ORCL",
  "PLTR",
  "COIN",
  "UBER",
  "SPOT",
  "SONY",
  "ASML",
  "ADBE",
  "AVGO",
  "QCOM",
  "CSCO",
  "PYPL",
  "SHOP",
  "SNOW",
  "CRWD",
  "MRNA",
  "BABA",
  "PDD",
  "SBUX",
  "COST",
  "WMT",
  "JPM",
  "UNH",
  "BRK",
]);

export interface StockPoint {
  timestamp: number; // unix seconds
  close: number;
  high?: number;
  low?: number;
  volume?: number;
}

export interface StockSeries {
  symbol: string;
  shortName: string;
  currency: string;
  exchangeName: string;
  rangeKey: StockRangeKey;
  rangeLabel: string;
  regularMarketPrice: number;
  previousClose: number;
  dayChange: number;
  dayChangePercent: number;
  periodStartPrice: number;
  periodChangePercent: number;
  periodHigh: number;
  periodLow: number;
  points: StockPoint[];
}

export function parseStockRange(raw?: string): StockRangeKey | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "5d" || cleaned === "1w" || cleaned === "1minggu") return "1w";
  if (cleaned === "1m" || cleaned === "1mo" || cleaned === "1bulan") return "1m";
  if (cleaned === "3m" || cleaned === "3mo" || cleaned === "3bulan") return "3m";
  if (cleaned === "6m" || cleaned === "6mo" || cleaned === "6bulan") return "6m";
  if (cleaned === "1y" || cleaned === "1yr" || cleaned === "1tahun") return "1y";
  if (cleaned === "ytd") return "ytd";
  return null;
}

export function buildCandidateSymbols(
  rawInput: string,
  marketHint?: "id" | "us",
): string[] {
  const cleaned = rawInput.trim().toUpperCase().replace(/^\$/, "");
  if (!cleaned) return [];

  if (TICKER_ALIASES[cleaned]) {
    return [TICKER_ALIASES[cleaned]];
  }

  // Already has market suffix/prefix (e.g. BBCA.JK, BTC-USD, ^JKSE, GC=F)
  if (/[.\-^=]/.test(cleaned)) {
    return [cleaned];
  }

  if (marketHint === "id") {
    return [`${cleaned}.JK`, cleaned];
  }
  if (marketHint === "us") {
    return [cleaned, `${cleaned}.JK`];
  }

  // Smart heuristic: 4-letter tickers default to IDX (.JK) unless in well-known US set
  if (/^[A-Z]{4}$/.test(cleaned) && !KNOWN_US_4LETTER.has(cleaned)) {
    return [`${cleaned}.JK`, cleaned];
  }

  return [cleaned, `${cleaned}.JK`];
}

async function fetchYahooChartRaw(
  symbol: string,
  rangeKey: StockRangeKey,
): Promise<StockSeries | null> {
  const cfg = RANGE_MAP[rangeKey];
  const cacheKey = `${symbol}:${rangeKey}`;
  const cached = chartCache.get<StockSeries>(cacheKey);
  if (cached) return cached;

  const url = `${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`;
  const { data } = await axios.get<{
    chart?: {
      result?: Array<{
        meta?: {
          symbol?: string;
          shortName?: string;
          longName?: string;
          currency?: string;
          exchangeName?: string;
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          previousClose?: number;
        };
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            close?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
      error?: { description?: string } | null;
    };
  }>(url, {
    params: { range: cfg.range, interval: cfg.interval },
    timeout: 12000,
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    validateStatus: (status) => status < 500,
  });

  const result = data?.chart?.result?.[0];
  if (!result?.meta || !Array.isArray(result.timestamp)) {
    return null;
  }

  const quote = result.indicators?.quote?.[0];
  const closes = quote?.close ?? [];
  const highs = quote?.high ?? [];
  const lows = quote?.low ?? [];
  const volumes = quote?.volume ?? [];

  const points: StockPoint[] = [];
  for (let i = 0; i < result.timestamp.length; i++) {
    const c = closes[i];
    if (typeof c === "number" && Number.isFinite(c) && c > 0) {
      points.push({
        timestamp: result.timestamp[i],
        close: c,
        high: typeof highs[i] === "number" ? highs[i]! : undefined,
        low: typeof lows[i] === "number" ? lows[i]! : undefined,
        volume: typeof volumes[i] === "number" ? volumes[i]! : undefined,
      });
    }
  }

  if (points.length < 2) {
    return null;
  }

  const meta = result.meta;
  const lastPoint = points[points.length - 1];
  const prevPoint = points[points.length - 2];
  const firstPoint = points[0];

  const regularMarketPrice =
    typeof meta.regularMarketPrice === "number" &&
    Number.isFinite(meta.regularMarketPrice)
      ? meta.regularMarketPrice
      : lastPoint.close;

  const previousClose =
    typeof meta.previousClose === "number" && Number.isFinite(meta.previousClose)
      ? meta.previousClose
      : prevPoint.close;

  const dayChange = regularMarketPrice - previousClose;
  const dayChangePercent =
    previousClose > 0 ? (dayChange / previousClose) * 100 : 0;

  const periodStartPrice = firstPoint.close;
  const periodChangePercent =
    periodStartPrice > 0
      ? ((regularMarketPrice - periodStartPrice) / periodStartPrice) * 100
      : 0;

  let periodHigh = regularMarketPrice;
  let periodLow = regularMarketPrice;
  for (const pt of points) {
    const hi = pt.high ?? pt.close;
    const lo = pt.low ?? pt.close;
    if (hi > periodHigh) periodHigh = hi;
    if (lo < periodLow) periodLow = lo;
  }

  const series: StockSeries = {
    symbol: meta.symbol || symbol,
    shortName: meta.shortName || meta.longName || meta.symbol || symbol,
    currency: meta.currency || "USD",
    exchangeName: meta.exchangeName || "",
    rangeKey,
    rangeLabel: cfg.label,
    regularMarketPrice,
    previousClose,
    dayChange,
    dayChangePercent,
    periodStartPrice,
    periodChangePercent,
    periodHigh,
    periodLow,
    points,
  };

  chartCache.set(cacheKey, series);
  return series;
}

export async function fetchStockSeries(
  rawTicker: string,
  rangeKey: StockRangeKey = "1m",
  marketHint?: "id" | "us",
): Promise<StockSeries> {
  const candidates = buildCandidateSymbols(rawTicker, marketHint);
  if (candidates.length === 0) {
    throw new Error("Kode ticker tidak boleh kosong.");
  }

  for (const candidate of candidates) {
    try {
      const series = await fetchYahooChartRaw(candidate, rangeKey);
      if (series) return series;
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    `Ticker *"${rawTicker.toUpperCase()}"* tidak ditemukan di Yahoo Finance. Coba tambahkan akhiran seperti \`.JK\` (saham IDX) atau \`-USD\` (kripto).`,
  );
}

export function formatMoney(value: number, currency: string): string {
  const upper = currency.toUpperCase();
  if (upper === "IDR") {
    return `Rp${Math.round(value).toLocaleString("id-ID")}`;
  }
  const decimals = value >= 100 ? 2 : value >= 1 ? 2 : 4;
  const prefix = upper === "USD" ? "$" : `${upper} `;
  return `${prefix}${value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatSignedPercent(pct: number): string {
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

export function formatStockSummary(series: StockSeries): string {
  const trendEmoji = series.periodChangePercent >= 0 ? "📈" : "📉";
  const dayEmoji = series.dayChange >= 0 ? "🟢" : "🔴";
  const dayChangeAbs = formatMoney(Math.abs(series.dayChange), series.currency);
  const daySign = series.dayChange >= 0 ? "+" : "-";

  return [
    `${trendEmoji} *${series.symbol}* — ${series.shortName}`,
    "",
    `💵 *Harga:* ${formatMoney(series.regularMarketPrice, series.currency)}`,
    `${dayEmoji} *Harian:* ${daySign}${dayChangeAbs} (${formatSignedPercent(series.dayChangePercent)})`,
    `📊 *Tren ${series.rangeLabel}:* ${formatSignedPercent(series.periodChangePercent)}`,
    `⬆️ *Tertinggi (${series.rangeLabel}):* ${formatMoney(series.periodHigh, series.currency)}`,
    `⬇️ *Terendah (${series.rangeLabel}):* ${formatMoney(series.periodLow, series.currency)}`,
    "",
    `_Exchange: ${series.exchangeName || "Market"} • Sumber: Yahoo Finance_`,
  ].join("\n");
}

function formatAxisDate(unixSeconds: number, rangeKey: StockRangeKey): string {
  const d = new Date(unixSeconds * 1000);
  if (rangeKey === "1y") {
    return new Intl.DateTimeFormat("id-ID", {
      month: "short",
      year: "2-digit",
      timeZone: "Asia/Jakarta",
    }).format(d);
  }
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    timeZone: "Asia/Jakarta",
  }).format(d);
}

export async function renderStockChartPng(
  series: StockSeries,
): Promise<Buffer> {
  const W = 940;
  const H = 560;
  const padL = 44;
  const padR = 112; // Right-aligned Y-axis like real editorial/trading charts
  const padT = 158;
  const padB = 72;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const prices = series.points.map((p) => p.close);
  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  const spread = rawMax - rawMin || rawMax * 0.05 || 1;
  const minY = rawMin - spread * 0.1;
  const maxY = rawMax + spread * 0.1;

  const isUp = series.periodChangePercent >= 0;
  const accent = isUp ? "#0F766E" : "#B91C1C";
  const accentTint = isUp ? "#0F766E" : "#B91C1C";

  const coords = series.points.map((pt, i) => {
    const x = padL + (i / (series.points.length - 1)) * plotW;
    const y = padT + ((maxY - pt.close) / (maxY - minY)) * plotH;
    return { x, y, pt };
  });

  // Locate high & low points on the plotted curve for clean editorial callouts
  let hiIdx = 0;
  let loIdx = 0;
  for (let i = 1; i < coords.length; i++) {
    if (coords[i].pt.close > coords[hiIdx].pt.close) hiIdx = i;
    if (coords[i].pt.close < coords[loIdx].pt.close) loIdx = i;
  }

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${(padL + plotW).toFixed(1)},${(padT + plotH).toFixed(1)} L${padL.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  // Horizontal hairline rules + right-aligned Y-axis ticks
  const yTicks: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const ratio = i / 4;
    const y = padT + ratio * plotH;
    const val = maxY - ratio * (maxY - minY);
    yTicks.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="${i === 4 ? "#C8C3B8" : "#E5E1D8"}" stroke-width="${i === 4 ? "1.2" : "1"}"/>`,
      `<text x="${padL + plotW + 12}" y="${(y + 4).toFixed(1)}" text-anchor="start" fill="#6B665E" font-family="${MONO_FONT_STACK}" font-size="11.5">${escapeXml(formatMoney(val, series.currency))}</text>`,
    );
  }

  // Opening / period-start dashed reference baseline
  const startY = padT + ((maxY - series.periodStartPrice) / (maxY - minY)) * plotH;
  const startLine = `<line x1="${padL}" y1="${startY.toFixed(1)}" x2="${padL + plotW}" y2="${startY.toFixed(1)}" stroke="#9E988C" stroke-width="1" stroke-dasharray="3 4"/>`;

  // X-axis date ticks
  const xTicks: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const idx = Math.round((i / 4) * (coords.length - 1));
    const c = coords[idx];
    const anchor = i === 0 ? "start" : i === 4 ? "end" : "middle";
    xTicks.push(
      `<line x1="${c.x.toFixed(1)}" y1="${padT + plotH}" x2="${c.x.toFixed(1)}" y2="${padT + plotH + 6}" stroke="#B8B2A6" stroke-width="1"/>`,
      `<text x="${c.x.toFixed(1)}" y="${padT + plotH + 24}" text-anchor="${anchor}" fill="#6B665E" font-family="${SANS_FONT_STACK}" font-size="11.5">${escapeXml(formatAxisDate(c.pt.timestamp, series.rangeKey))}</text>`,
    );
  }

  const last = coords[coords.length - 1];
  const hiPt = coords[hiIdx];
  const loPt = coords[loIdx];

  const hiAnchor = hiPt.x > padL + plotW - 110 ? "end" : hiPt.x < padL + 90 ? "start" : "middle";
  const loAnchor = loPt.x > padL + plotW - 110 ? "end" : loPt.x < padL + 90 ? "start" : "middle";

  const priceText = formatMoney(series.regularMarketPrice, series.currency);
  const deltaText = `${formatSignedPercent(series.periodChangePercent)} (${series.rangeLabel})`;
  const daySign = series.dayChange >= 0 ? "+" : "-";
  const dayDelta = `${daySign}${formatMoney(Math.abs(series.dayChange), series.currency)} (${formatSignedPercent(series.dayChangePercent)})`;
  const kicker = `${(series.exchangeName || "MARKET").toUpperCase()}  /  ${series.rangeLabel.toUpperCase()}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="editorialArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${accentTint}" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="${accentTint}" stop-opacity="0.00"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="#F7F5F0"/>
  <rect x="0" y="0" width="${W}" height="5" fill="${accent}"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="#E0DCD2" stroke-width="1"/>

  <!-- Editorial Header -->
  <text x="${padL}" y="34" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11" font-weight="700" letter-spacing="1.2">${escapeXml(kicker)}</text>
  <text x="${padL}" y="68" fill="#161614" font-family="${SANS_FONT_STACK}" font-size="30" font-weight="700">${escapeXml(series.symbol)} <tspan fill="#6B665E" font-size="16" font-weight="400">${escapeXml(series.shortName.slice(0, 34))}</tspan></text>

  <!-- Price + Delta on right -->
  <text x="${W - padL}" y="58" text-anchor="end" fill="#161614" font-family="${MONO_FONT_STACK}" font-size="30" font-weight="700">${escapeXml(priceText)}</text>
  <text x="${W - padL}" y="82" text-anchor="end" fill="${accent}" font-family="${MONO_FONT_STACK}" font-size="14" font-weight="700">${escapeXml(deltaText)}</text>

  <!-- Metadata Strip -->
  <line x1="${padL}" y1="100" x2="${W - padL}" y2="100" stroke="#DDD8CE" stroke-width="1"/>
  <text x="${padL}" y="122" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11.5">HARIAN  <tspan fill="#161614" font-family="${MONO_FONT_STACK}" font-weight="700">${escapeXml(dayDelta)}</tspan></text>
  <text x="${padL + 330}" y="122" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11.5">HIGH  <tspan fill="#161614" font-family="${MONO_FONT_STACK}" font-weight="700">${escapeXml(formatMoney(series.periodHigh, series.currency))}</tspan></text>
  <text x="${padL + 540}" y="122" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11.5">LOW  <tspan fill="#161614" font-family="${MONO_FONT_STACK}" font-weight="700">${escapeXml(formatMoney(series.periodLow, series.currency))}</tspan></text>
  <line x1="${padL}" y1="136" x2="${W - padL}" y2="136" stroke="#DDD8CE" stroke-width="1"/>

  <!-- Plot -->
  ${yTicks.join("\n  ")}
  ${startLine}
  <path d="${areaPath}" fill="url(#editorialArea)"/>
  <path d="${linePath}" fill="none" stroke="${accent}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>

  <!-- High & Low Markers -->
  <circle cx="${hiPt.x.toFixed(1)}" cy="${hiPt.y.toFixed(1)}" r="3.5" fill="#F7F5F0" stroke="#161614" stroke-width="1.8"/>
  <text x="${hiPt.x.toFixed(1)}" y="${Math.max(padT + 12, hiPt.y - 10).toFixed(1)}" text-anchor="${hiAnchor}" fill="#4A463F" font-family="${MONO_FONT_STACK}" font-size="10.5" font-weight="700">H ${escapeXml(formatMoney(hiPt.pt.close, series.currency))}</text>
  <circle cx="${loPt.x.toFixed(1)}" cy="${loPt.y.toFixed(1)}" r="3.5" fill="#F7F5F0" stroke="#161614" stroke-width="1.8"/>
  <text x="${loPt.x.toFixed(1)}" y="${Math.min(padT + plotH - 6, loPt.y + 18).toFixed(1)}" text-anchor="${loAnchor}" fill="#4A463F" font-family="${MONO_FONT_STACK}" font-size="10.5" font-weight="700">L ${escapeXml(formatMoney(loPt.pt.close, series.currency))}</text>

  <!-- Latest price dot + right-axis price tag -->
  <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="4.5" fill="${accent}" stroke="#F7F5F0" stroke-width="2"/>
  <rect x="${padL + plotW + 6}" y="${(last.y - 11).toFixed(1)}" width="${padR - 14}" height="22" rx="3" fill="${accent}"/>
  <text x="${padL + plotW + 12}" y="${(last.y + 4).toFixed(1)}" fill="#FFFFFF" font-family="${MONO_FONT_STACK}" font-size="11" font-weight="700">${escapeXml(formatMoney(series.regularMarketPrice, series.currency))}</text>

  ${xTicks.join("\n  ")}

  <!-- Footer -->
  <text x="${padL}" y="${H - 16}" fill="#8C867B" font-family="${SANS_FONT_STACK}" font-size="10.5">Sumber: Yahoo Finance</text>
  <text x="${W - padL}" y="${H - 16}" text-anchor="end" fill="#8C867B" font-family="${MONO_FONT_STACK}" font-size="10.5">Garis putus = harga awal periode</text>
</svg>`;

  return renderSvgToPng(svg, 144);
}

// Print-editorial ink palette (high contrast on archival paper)
const COMPARE_PALETTE = [
  "#1D4ED8", // editorial cobalt
  "#0F766E", // deep teal
  "#C2410C", // terracotta
  "#7E22CE", // royal plum
  "#A16207", // warm ochre
];

export async function renderCompareChartPng(
  seriesList: StockSeries[],
): Promise<Buffer> {
  const W = 980;
  const H = 580;
  const padL = 74;
  const padR = 176; // Dedicated right lane for direct end-of-line labels
  const padT = 132;
  const padB = 72;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const normalizedSeries = seriesList.map((s) => {
    const base = s.points[0].close || 1;
    const pctPoints = s.points.map((pt) => ({
      timestamp: pt.timestamp,
      pct: ((pt.close - base) / base) * 100,
    }));
    return { series: s, pctPoints };
  });

  const allPcts = normalizedSeries.flatMap((ns) => ns.pctPoints.map((p) => p.pct));
  const rawMin = Math.min(0, ...allPcts);
  const rawMax = Math.max(0, ...allPcts);
  const spread = rawMax - rawMin || 10;
  const minY = rawMin - spread * 0.12;
  const maxY = rawMax + spread * 0.12;

  const allTs = normalizedSeries.flatMap((ns) =>
    ns.pctPoints.map((p) => p.timestamp),
  );
  const minTs = Math.min(...allTs);
  const maxTs = Math.max(...allTs) || minTs + 1;

  const yTicks: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const ratio = i / 4;
    const y = padT + ratio * plotH;
    const val = maxY - ratio * (maxY - minY);
    yTicks.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="${i === 4 ? "#C8C3B8" : "#E5E1D8"}" stroke-width="${i === 4 ? "1.2" : "1"}"/>`,
      `<text x="${padL - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6B665E" font-family="${MONO_FONT_STACK}" font-size="11.5">${val >= 0 ? "+" : ""}${val.toFixed(1)}%</text>`,
    );
  }

  // Zero baseline in crisp charcoal
  const zeroY = padT + ((maxY - 0) / (maxY - minY)) * plotH;
  const zeroLine = `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${padL + plotW}" y2="${zeroY.toFixed(1)}" stroke="#4A463F" stroke-width="1.3" stroke-dasharray="4 3"/>`;

  const paths: string[] = [];
  const legendChips: string[] = [];
  const endLabels: Array<{
    y: number;
    color: string;
    symbol: string;
    pctText: string;
  }> = [];

  normalizedSeries.forEach((ns, idx) => {
    const color = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
    const pts = ns.pctPoints.map((p) => {
      const x = padL + ((p.timestamp - minTs) / (maxTs - minTs || 1)) * plotW;
      const y = padT + ((maxY - p.pct) / (maxY - minY)) * plotH;
      return { x, y };
    });
    const d = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const end = pts[pts.length - 1];
    paths.push(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`,
      `<circle cx="${end.x.toFixed(1)}" cy="${end.y.toFixed(1)}" r="4" fill="${color}" stroke="#F7F5F0" stroke-width="2"/>`,
    );

    const pctText = formatSignedPercent(ns.series.periodChangePercent);
    endLabels.push({
      y: end.y,
      color,
      symbol: ns.series.symbol,
      pctText,
    });

    const lx = padL + idx * 172;
    legendChips.push(
      `<line x1="${lx}" y1="96" x2="${lx + 16}" y2="96" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`,
      `<text x="${lx + 24}" y="100" fill="#161614" font-family="${MONO_FONT_STACK}" font-size="12" font-weight="700">${escapeXml(ns.series.symbol)}</text>`,
    );
  });

  // De-overlap right-hand direct end labels
  endLabels.sort((a, b) => a.y - b.y);
  const minGap = 24;
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < minGap) {
      endLabels[i].y = endLabels[i - 1].y + minGap;
    }
  }
  const endLabelSvg = endLabels
    .map((lbl) => {
      const clampedY = Math.max(padT + 10, Math.min(padT + plotH, lbl.y));
      return `
        <text x="${padL + plotW + 14}" y="${(clampedY + 4).toFixed(1)}" fill="${lbl.color}" font-family="${MONO_FONT_STACK}" font-size="12" font-weight="700">${escapeXml(lbl.symbol)} ${escapeXml(lbl.pctText)}</text>
      `;
    })
    .join("");

  const xTicks: string[] = [];
  const refRange = seriesList[0].rangeKey;
  for (let i = 0; i <= 4; i++) {
    const ts = minTs + (i / 4) * (maxTs - minTs);
    const x = padL + (i / 4) * plotW;
    const anchor = i === 0 ? "start" : i === 4 ? "end" : "middle";
    xTicks.push(
      `<line x1="${x.toFixed(1)}" y1="${padT + plotH}" x2="${x.toFixed(1)}" y2="${padT + plotH + 6}" stroke="#B8B2A6" stroke-width="1"/>`,
      `<text x="${x.toFixed(1)}" y="${padT + plotH + 24}" text-anchor="${anchor}" fill="#6B665E" font-family="${SANS_FONT_STACK}" font-size="11.5">${escapeXml(formatAxisDate(ts, refRange))}</text>`,
    );
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#F7F5F0"/>
  <rect x="0" y="0" width="${W}" height="5" fill="#161614"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="#E0DCD2" stroke-width="1"/>

  <text x="${padL}" y="34" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11" font-weight="700" letter-spacing="1.2">PERBANDINGAN RETURN RELATIF  /  ${escapeXml(seriesList[0].rangeLabel.toUpperCase())}</text>
  <text x="${padL}" y="68" fill="#161614" font-family="${SANS_FONT_STACK}" font-size="26" font-weight="700">${escapeXml(seriesList.map((s) => s.symbol).join(" vs "))}</text>

  ${legendChips.join("\n  ")}
  <line x1="${padL}" y1="112" x2="${W - 36}" y2="112" stroke="#DDD8CE" stroke-width="1"/>

  ${yTicks.join("\n  ")}
  ${zeroLine}
  ${paths.join("\n  ")}
  ${endLabelSvg}
  ${xTicks.join("\n  ")}

  <text x="${padL}" y="${H - 16}" fill="#8C867B" font-family="${SANS_FONT_STACK}" font-size="10.5">Perubahan persentase dari awal periode (0% = titik awal) • Yahoo Finance</text>
</svg>`;

  return renderSvgToPng(svg, 144);
}

export function formatCompareSummary(seriesList: StockSeries[]): string {
  const sorted = [...seriesList].sort(
    (a, b) => b.periodChangePercent - a.periodChangePercent,
  );
  const lines = [
    `📊 *Perbandingan Performa (${sorted[0].rangeLabel})*`,
    "",
  ];
  sorted.forEach((s, idx) => {
    const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : "•";
    const emoji = s.periodChangePercent >= 0 ? "🟢" : "🔴";
    lines.push(
      `${medal} *${s.symbol}* (${s.shortName.slice(0, 26)})`,
      `   ${emoji} Return: *${formatSignedPercent(s.periodChangePercent)}* | Harga: ${formatMoney(s.regularMarketPrice, s.currency)}`,
    );
  });
  lines.push("", "_Sumber: Yahoo Finance_");
  return lines.join("\n");
}
