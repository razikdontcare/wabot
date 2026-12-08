import sharp from "sharp";
import QRCode from "qrcode";
import jsQRImport, { type QRCode as JsQrResult } from "jsqr";
import hljs from "highlight.js";
import axios from "axios";
import webpmux from "node-webpmux";
import {
  escapeXml,
  MONO_FONT_STACK,
  renderSvgToPng,
  SANS_FONT_STACK,
  wrapTextLines,
} from "../../shared/utils/svgHelper.js";
import { addExif, normalizeStickerWebp } from "../../shared/utils/stickerProcessor.js";
import { BotConfig } from "../../infrastructure/config/config.js";

// ============================================================================
// 1. Quote Chat (!qc)
// ============================================================================

export interface QuoteChatOptions {
  authorName: string;
  text: string;
  avatarBuffer?: Buffer | null;
  theme?: "dark" | "light";
  timeLabel?: string;
}

const AVATAR_COLORS = [
  "#C2410C",
  "#0F766E",
  "#1D4ED8",
  "#9D174D",
  "#6D28D9",
  "#B45309",
  "#047857",
  "#334155",
];

function pickColorForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export async function renderQuoteChatPng(
  opts: QuoteChatOptions,
): Promise<Buffer> {
  const theme = opts.theme ?? "dark";
  const isDark = theme === "dark";
  const bubbleBg = isDark ? "#1F2C33" : "#FFFFFF";
  const bubbleStroke = isDark ? "#2D3B44" : "#D9D6CE";
  const textColor = isDark ? "#E9EDEF" : "#111B21";
  const timeColor = isDark ? "#8696A0" : "#667781";
  const authorColor = isDark ? pickColorForName(opts.authorName) : pickColorForName(opts.authorName);

  const lines = wrapTextLines(opts.text.trim(), 29, 12);
  const longestLine = Math.max(
    opts.authorName.length,
    ...lines.map((l) => l.length),
    12,
  );

  const fontSize = 23;
  const lineHeight = 32;
  const avatarSize = 62;
  const padX = 22;
  const bubbleW = Math.min(436, Math.max(220, Math.round(longestLine * 13.2 + padX * 2 + 10)));
  const bubbleH = Math.max(92, 46 + lines.length * lineHeight + 28);

  const margin = 22;
  const gap = 16;
  const W = margin * 2 + avatarSize + gap + bubbleW;
  const H = margin * 2 + Math.max(avatarSize, bubbleH);

  let avatarSvg = "";
  const cx = margin + avatarSize / 2;
  const cy = margin + avatarSize / 2;
  if (opts.avatarBuffer) {
    try {
      const avatarPng = await sharp(opts.avatarBuffer)
        .resize(avatarSize, avatarSize, { fit: "cover" })
        .png()
        .toBuffer();
      const b64 = avatarPng.toString("base64");
      avatarSvg = `
        <clipPath id="avatarClip">
          <circle cx="${cx}" cy="${cy}" r="${avatarSize / 2}"/>
        </clipPath>
        <image href="data:image/png;base64,${b64}" x="${margin}" y="${margin}" width="${avatarSize}" height="${avatarSize}" clip-path="url(#avatarClip)"/>
        <circle cx="${cx}" cy="${cy}" r="${avatarSize / 2}" fill="none" stroke="${bubbleStroke}" stroke-width="1.5"/>
      `;
    } catch {
      // Fallback to initials below
    }
  }

  if (!avatarSvg) {
    avatarSvg = `
      <circle cx="${cx}" cy="${cy}" r="${avatarSize / 2}" fill="${authorColor}"/>
      <text x="${cx}" y="${cy + 8}" text-anchor="middle" fill="#FFFFFF" font-family="${SANS_FONT_STACK}" font-size="22" font-weight="700">${escapeXml(getInitials(opts.authorName))}</text>
    `;
  }

  const bx = margin + avatarSize + gap;
  const by = margin;
  const r = 14;

  // One continuous unified WhatsApp bubble path with integrated top-left tail (zero seam!)
  const bubblePath = [
    `M ${bx - 10} ${by}`,
    `L ${bx + bubbleW - r} ${by}`,
    `A ${r} ${r} 0 0 1 ${bx + bubbleW} ${by + r}`,
    `L ${bx + bubbleW} ${by + bubbleH - r}`,
    `A ${r} ${r} 0 0 1 ${bx + bubbleW - r} ${by + bubbleH}`,
    `L ${bx + r} ${by + bubbleH}`,
    `A ${r} ${r} 0 0 1 ${bx} ${by + bubbleH - r}`,
    `L ${bx} ${by + 16}`,
    `L ${bx - 12} ${by + 3}`,
    `Q ${bx - 14} ${by} ${bx - 10} ${by}`,
    "Z",
  ].join(" ");

  const textTspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${bx + padX}" y="${by + 66 + idx * lineHeight}">${escapeXml(line || " ")}</tspan>`,
    )
    .join("");

  const timeLabel =
    opts.timeLabel ||
    new Intl.DateTimeFormat("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Jakarta",
    }).format(new Date());

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="bubbleShadow" x="-10%" y="-10%" width="125%" height="130%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#000000" flood-opacity="${isDark ? "0.28" : "0.10"}"/>
    </filter>
  </defs>
  ${avatarSvg}
  <path d="${bubblePath}" fill="${bubbleBg}" stroke="${bubbleStroke}" stroke-width="1" filter="url(#bubbleShadow)"/>
  <text x="${bx + padX}" y="${by + 33}" fill="${isDark ? "#53BDEB" : authorColor}" font-family="${SANS_FONT_STACK}" font-size="18" font-weight="700">${escapeXml(opts.authorName.slice(0, 28))}</text>
  <text fill="${textColor}" font-family="${SANS_FONT_STACK}" font-size="${fontSize}">${textTspans}</text>
  <text x="${bx + bubbleW - 18}" y="${by + bubbleH - 13}" text-anchor="end" fill="${timeColor}" font-family="${SANS_FONT_STACK}" font-size="13.5">${escapeXml(timeLabel)}</text>
</svg>`;

  return renderSvgToPng(svg, 144);
}

// ============================================================================
// 2. Brat Generator (!brat static + animated)
// ============================================================================

function estimateBratWordUnits(word: string): number {
  let units = 0;
  for (const ch of word) {
    if ("mwMW@%".includes(ch)) units += 0.94;
    else if ("iljtfI.,!':;|1".includes(ch)) units += 0.38;
    else if ("r".includes(ch)) units += 0.44;
    else units += 0.66;
  }
  return Math.max(0.5, units);
}

export async function renderBratPng(text: string): Promise<Buffer> {
  const cleaned = text.trim().toLowerCase().slice(0, 180);
  const size = 512;
  const pad = 28;

  // Authentic Charli XCX brat aesthetic: regular weight (400), balanced full-width justified lines
  const allWords = cleaned.split(/\s+/).filter(Boolean);
  let fontSize = 72;
  let targetLines = 1;

  if (cleaned.length > 100) {
    fontSize = 38;
    targetLines = 6;
  } else if (cleaned.length > 65) {
    fontSize = 48;
    targetLines = 5;
  } else if (cleaned.length > 36) {
    fontSize = 56;
    targetLines = 4;
  } else if (cleaned.length > 18) {
    fontSize = 66;
    targetLines = 3;
  } else if (cleaned.length > 9) {
    fontSize = 80;
    targetLines = 2;
  } else {
    fontSize = 104;
    targetLines = 1;
  }

  // Balance words across lines so no lonely orphan word sits at the bottom
  const maxCharsPerLine = Math.max(
    8,
    Math.ceil(cleaned.length / targetLines) + 2,
  );
  const lines = wrapTextLines(cleaned, maxCharsPerLine, 9).filter(Boolean);

  // If the last line is a single short orphan word and previous line has >=3 words, rebalance
  if (lines.length >= 2) {
    const lastWords = lines[lines.length - 1].split(/\s+/);
    const prevWords = lines[lines.length - 2].split(/\s+/);
    if (lastWords.length === 1 && prevWords.length >= 3) {
      const moved = prevWords.pop()!;
      lines[lines.length - 2] = prevWords.join(" ");
      lines[lines.length - 1] = `${moved} ${lastWords[0]}`;
    }
  }

  // Ensure every line fits with a guaranteed minimum word-gap (0.45 * fontSize) so wide glyphs (m/w) never collide
  const innerW = size - pad * 2;
  const minWordGapUnits = 0.45;
  let maxLineUnits = 1;
  for (const line of lines) {
    const words = line.split(/\s+/).filter(Boolean);
    const wordsUnits = words.reduce(
      (sum, w) => sum + estimateBratWordUnits(w),
      0,
    );
    const totalUnits = wordsUnits + Math.max(0, words.length - 1) * minWordGapUnits;
    if (totalUnits > maxLineUnits) maxLineUnits = totalUnits;
  }
  const maxFittingFont = Math.floor((innerW / maxLineUnits) * 0.96);
  fontSize = Math.min(fontSize, Math.max(24, maxFittingFont));

  const lineHeight = Math.round(fontSize * 1.12);
  const totalHeight = lines.length * lineHeight;
  const startY = Math.max(
    pad + fontSize * 0.85,
    Math.round((size - totalHeight) / 2 + fontSize * 0.8),
  );

  // Manual edge-to-edge justification (librsvg ignores SVG textLength)
  const lineElements = lines
    .map((line, idx) => {
      const y = startY + idx * lineHeight;
      const words = line.split(/\s+/).filter(Boolean);

      if (words.length <= 1 || allWords.length <= 2) {
        return `<text x="${size / 2}" y="${y}" text-anchor="middle" fill="#000000" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="400">${escapeXml(line)}</text>`;
      }

      if (words.length === 2) {
        return [
          `<text x="${pad}" y="${y}" text-anchor="start" fill="#000000" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="400">${escapeXml(words[0])}</text>`,
          `<text x="${size - pad}" y="${y}" text-anchor="end" fill="#000000" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="400">${escapeXml(words[1])}</text>`,
        ].join("\n    ");
      }

      // 3+ words: distribute outer words to left/right margins and inner words proportionally by estimated glyph width
      const wordWidths = words.map((w) => estimateBratWordUnits(w) * fontSize);
      const totalTextW = wordWidths.reduce((a, b) => a + b, 0);
      const gapSpace = Math.max(
        fontSize * 0.35,
        (innerW - totalTextW) / (words.length - 1),
      );
      let cursorX = pad;

      return words
        .map((w, wi) => {
          if (wi === 0) {
            cursorX += wordWidths[0] + gapSpace;
            return `<text x="${pad}" y="${y}" text-anchor="start" fill="#000000" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="400">${escapeXml(w)}</text>`;
          }
          if (wi === words.length - 1) {
            return `<text x="${size - pad}" y="${y}" text-anchor="end" fill="#000000" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="400">${escapeXml(w)}</text>`;
          }
          const cx = cursorX + wordWidths[wi] / 2;
          cursorX += wordWidths[wi] + gapSpace;
          return `<text x="${cx.toFixed(1)}" y="${y}" text-anchor="middle" fill="#000000" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="400">${escapeXml(w)}</text>`;
        })
        .join("\n    ");
    })
    .join("\n    ");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" fill="#8ACE00"/>
  <g transform="translate(${size / 2}, 0) scale(0.92, 1.04) translate(${-size / 2}, 0)">
    ${lineElements}
  </g>
</svg>`;

  // Authentic low-res raster softening
  return sharp(Buffer.from(svg, "utf-8"))
    .resize(220, 220)
    .blur(0.75)
    .resize(size, size, { kernel: sharp.kernel.cubic })
    .png()
    .toBuffer();
}

export async function renderBratAnimatedSticker(text: string): Promise<Buffer> {
  const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 18);
  if (words.length <= 1) {
    const png = await renderBratPng(text);
    const webp = await sharp(png).webp({ quality: 82 }).toBuffer();
    const withExif = await addExif(webp, "Brat Sticker", BotConfig.name);
    return Buffer.from(withExif);
  }

  // Mux directly with node-webpmux for exact frame count (no duplicate tail frame) and exact ms delays
  const frames = [];
  for (let i = 0; i < words.length; i++) {
    const partial = words.slice(0, i + 1).join(" ");
    const framePng = await renderBratPng(partial);
    const frameWebp = await sharp(framePng).webp({ quality: 78 }).toBuffer();
    const delay = i === words.length - 1 ? 1600 : 420;
    const frame = await webpmux.Image.generateFrame({
      buffer: frameWebp,
      delay,
      blend: false,
      dispose: false,
    });
    frames.push(frame);
  }

  const rawAnimWebp = await webpmux.Image.save(null, {
    frames,
    width: 512,
    height: 512,
    bgColor: [138, 206, 0, 255],
    loops: 0,
  });

  const normalized = normalizeStickerWebp(rawAnimWebp, true);
  const withExif = await addExif(
    normalized,
    "Brat Sticker",
    BotConfig.name,
    undefined,
    true,
  );
  return Buffer.from(withExif);
}

// ============================================================================
// 3. QR Generate & Scan (!qr)
// ============================================================================

export type QrErrorCorrectionLevel = "L" | "M" | "Q" | "H";

export interface QrGenerateOptions {
  errorCorrectionLevel?: QrErrorCorrectionLevel;
  logoBuffer?: Buffer | null;
}

export function normalizeQrEcLevel(
  raw?: string,
): QrErrorCorrectionLevel | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (upper === "L" || upper === "LOW") return "L";
  if (upper === "M" || upper === "MEDIUM") return "M";
  if (upper === "Q" || upper === "QUARTILE") return "Q";
  if (upper === "H" || upper === "HIGH") return "H";
  return null;
}

export async function generateQrPng(
  content: string,
  options?: QrGenerateOptions,
): Promise<Buffer> {
  const hasLogo = Boolean(options?.logoBuffer && options.logoBuffer.length > 0);
  // Default to H (30% recovery) when embedding a center logo so scanning stays instant & reliable
  const ecLevel: QrErrorCorrectionLevel =
    options?.errorCorrectionLevel ?? (hasLogo ? "H" : "M");

  const qrSize = 460;
  const qrRaw = await QRCode.toBuffer(content, {
    type: "png",
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: ecLevel,
    color: { dark: "#161614", light: "#FFFFFF" },
  });

  // Frame inside a crisp minimalist archival print card (preserves generous quiet zone for scanning)
  const pad = 34;
  const footerH = 54;
  const W = qrSize + pad * 2;
  const H = qrSize + pad * 2 + footerH;
  const b64 = qrRaw.toString("base64");

  let logoSvg = "";
  if (hasLogo && options?.logoBuffer) {
    // Keep logo plate <= 21% of QR width (well within EC-H 30% tolerance) with crisp white quiet halo
    const logoSize = Math.round(qrSize * 0.19); // ~87px
    const framePad = 8;
    const frameSize = logoSize + framePad * 2;
    const fx = pad + Math.round((qrSize - frameSize) / 2);
    const fy = pad + Math.round((qrSize - frameSize) / 2);
    const lx = fx + framePad;
    const ly = fy + framePad;

    const resizedLogo = await sharp(options.logoBuffer)
      .resize(logoSize, logoSize, { fit: "cover" })
      .png()
      .toBuffer();
    const logoB64 = resizedLogo.toString("base64");

    logoSvg = `
      <defs>
        <clipPath id="qrLogoClip">
          <rect x="${lx}" y="${ly}" width="${logoSize}" height="${logoSize}" rx="6"/>
        </clipPath>
      </defs>
      <rect x="${fx}" y="${fy}" width="${frameSize}" height="${frameSize}" rx="6" fill="#FFFFFF"/>
      <image href="data:image/png;base64,${logoB64}" x="${lx}" y="${ly}" width="${logoSize}" height="${logoSize}" clip-path="url(#qrLogoClip)"/>
    `;
  }

  let label = content.trim();
  try {
    const parsed = new URL(label);
    label = parsed.host + (parsed.pathname !== "/" ? parsed.pathname : "");
  } catch {
    // plain text
  }
  if (label.length > 34) label = `${label.slice(0, 31)}...`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#F7F5F0"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="#DFDBD0" stroke-width="1"/>
  <rect x="${pad - 8}" y="${pad - 8}" width="${qrSize + 16}" height="${qrSize + 16}" fill="#FFFFFF" stroke="#E5E1D8" stroke-width="1"/>
  <image href="data:image/png;base64,${b64}" x="${pad}" y="${pad}" width="${qrSize}" height="${qrSize}"/>
  ${logoSvg}
  <line x1="${pad - 8}" y1="${pad + qrSize + 24}" x2="${W - pad + 8}" y2="${pad + qrSize + 24}" stroke="#DDD8CE" stroke-width="1"/>
  <text x="${pad - 8}" y="${H - 22}" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11" font-weight="700" letter-spacing="1.2">QR CODE · EC ${ecLevel}</text>
  <text x="${W - pad + 8}" y="${H - 22}" text-anchor="end" fill="#161614" font-family="${MONO_FONT_STACK}" font-size="12">${escapeXml(label)}</text>
</svg>`;

  return renderSvgToPng(svg, 96);
}

type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth" | "invertFirst" },
) => JsQrResult | null;

const jsQR: JsQrFn =
  typeof jsQRImport === "function"
    ? (jsQRImport as unknown as JsQrFn)
    : ((jsQRImport as unknown as { default: JsQrFn }).default);

export async function decodeQrFromImage(
  imageBuffer: Buffer,
): Promise<string | null> {
  const { data, info } = await sharp(imageBuffer)
    .ensureAlpha()
    .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height, {
    inversionAttempts: "attemptBoth",
  });
  return decoded?.data ?? null;
}

// ============================================================================
// 4. Color Palette Extractor (!palette)
// ============================================================================

export interface PaletteColor {
  r: number;
  g: number;
  b: number;
  hex: string;
  percentage: number;
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function colorDistSq(
  a: [number, number, number],
  b: [number, number, number],
): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

export async function extractDominantPalette(
  imageBuffer: Buffer,
  count = 6,
): Promise<PaletteColor[]> {
  const { data } = await sharp(imageBuffer)
    .removeAlpha()
    .resize(64, 64, { fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels: Array<[number, number, number]> = [];
  for (let i = 0; i < data.length; i += 3) {
    pixels.push([data[i], data[i + 1], data[i + 2]]);
  }
  if (pixels.length === 0) return [];

  // Deterministic k-means++ style seed initialization
  const k = Math.min(count, pixels.length);
  const centroids: Array<[number, number, number]> = [pixels[0]];
  while (centroids.length < k) {
    let bestPixel = pixels[0];
    let bestDist = -1;
    for (let i = 0; i < pixels.length; i += 3) {
      const p = pixels[i];
      let minDist = Infinity;
      for (const c of centroids) {
        const d = colorDistSq(p, c);
        if (d < minDist) minDist = d;
      }
      if (minDist > bestDist) {
        bestDist = minDist;
        bestPixel = p;
      }
    }
    centroids.push([...bestPixel]);
  }

  const assignments = new Int32Array(pixels.length);
  for (let iter = 0; iter < 10; iter++) {
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const d = colorDistSq(p, centroids[c]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = c;
        }
      }
      assignments[i] = bestIdx;
      sums[bestIdx][0] += p[0];
      sums[bestIdx][1] += p[1];
      sums[bestIdx][2] += p[2];
      sums[bestIdx][3] += 1;
    }
    for (let c = 0; c < k; c++) {
      if (sums[c][3] > 0) {
        centroids[c] = [
          sums[c][0] / sums[c][3],
          sums[c][1] / sums[c][3],
          sums[c][2] / sums[c][3],
        ];
      }
    }
  }

  const counts = new Array<number>(k).fill(0);
  for (let i = 0; i < assignments.length; i++) {
    counts[assignments[i]]++;
  }

  return centroids
    .map((c, idx) => {
      const r = Math.round(c[0]);
      const g = Math.round(c[1]);
      const b = Math.round(c[2]);
      return {
        r,
        g,
        b,
        hex: rgbToHex(r, g, b),
        percentage: Math.round((counts[idx] / pixels.length) * 1000) / 10,
      };
    })
    .filter((item) => item.percentage > 0)
    .sort((a, b) => b.percentage - a.percentage);
}

export async function renderPaletteCardPng(
  colors: PaletteColor[],
): Promise<Buffer> {
  // Pantone / Print-Studio color specimen sheet on warm archival paper
  const swatchW = 158;
  const colorAreaH = 166;
  const labelAreaH = 74;
  const cardH = colorAreaH + labelAreaH;
  const gap = 14;
  const pad = 34;
  const innerW = colors.length * swatchW + (colors.length - 1) * gap;
  const W = pad * 2 + innerW;
  const H = 398;

  // Proportional composition bar showing exact visual weight of each extracted color
  const totalPct = colors.reduce((acc, c) => acc + c.percentage, 0) || 100;
  let stripX = pad;
  const stripSegments = colors
    .map((c, idx) => {
      const segW =
        idx === colors.length - 1
          ? pad + innerW - stripX
          : Math.max(8, Math.round((c.percentage / totalPct) * innerW));
      const rect = `<rect x="${stripX}" y="82" width="${segW}" height="12" fill="${c.hex}"/>`;
      stripX += segW;
      return rect;
    })
    .join("");

  const swatches = colors
    .map((c, idx) => {
      const x = pad + idx * (swatchW + gap);
      const y = 114;
      const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
      const chipTagColor = lum > 160 ? "#161614" : "#FFFFFF";
      const chipIndex = String(idx + 1).padStart(2, "0");

      return `
        <rect x="${x}" y="${y}" width="${swatchW}" height="${cardH}" rx="3" fill="#FFFFFF" stroke="#DEDAD0" stroke-width="1"/>
        <rect x="${x}" y="${y}" width="${swatchW}" height="${colorAreaH}" fill="${c.hex}"/>
        <text x="${x + 12}" y="${y + 22}" fill="${chipTagColor}" opacity="0.82" font-family="${MONO_FONT_STACK}" font-size="11" font-weight="700">${chipIndex}</text>
        <text x="${x + swatchW - 12}" y="${y + 22}" text-anchor="end" fill="${chipTagColor}" opacity="0.88" font-family="${MONO_FONT_STACK}" font-size="11" font-weight="700">${c.percentage.toFixed(1)}%</text>
        <text x="${x + 12}" y="${y + colorAreaH + 28}" fill="#161614" font-family="${MONO_FONT_STACK}" font-size="16" font-weight="700">${c.hex}</text>
        <text x="${x + 12}" y="${y + colorAreaH + 49}" fill="#7A7469" font-family="${MONO_FONT_STACK}" font-size="11">RGB ${c.r}, ${c.g}, ${c.b}</text>
      `;
    })
    .join("\n");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#F7F5F0"/>
  <rect x="0" y="0" width="${W}" height="4" fill="#161614"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="#E0DCD2" stroke-width="1"/>
  <text x="${pad}" y="34" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11" font-weight="700" letter-spacing="1.4">COLOR SPECIMEN</text>
  <text x="${pad}" y="62" fill="#161614" font-family="${SANS_FONT_STACK}" font-size="24" font-weight="700">Dominant Palette</text>
  <text x="${W - pad}" y="60" text-anchor="end" fill="#6B665E" font-family="${MONO_FONT_STACK}" font-size="12">${colors.length} SWATCHES</text>
  ${stripSegments}
  ${swatches}
  <text x="${pad}" y="${H - 16}" fill="#8C867B" font-family="${MONO_FONT_STACK}" font-size="10.5">K-MEANS COLOR EXTRACTION • HEX / RGB</text>
</svg>`;

  return renderSvgToPng(svg, 144);
}

// ============================================================================
// 5. Code Snapshot (!code)
// ============================================================================

// Calm, refined editorial dark-ink syntax theme (muted Nord/Zenburn balance — zero neon)
const HLJS_THEME: Record<string, string> = {
  keyword: "#EBCB8B",
  built_in: "#88C0D0",
  type: "#88C0D0",
  literal: "#D08770",
  number: "#D08770",
  string: "#A3BE8C",
  regexp: "#A3BE8C",
  symbol: "#81A1C1",
  title: "#88C0D0",
  function: "#88C0D0",
  params: "#D8DEE9",
  comment: "#6E7681",
  doctag: "#EBCB8B",
  meta: "#81A1C1",
  attr: "#D08770",
  attribute: "#D08770",
  variable: "#D8DEE9",
  property: "#B48EAD",
  operator: "#81A1C1",
  punctuation: "#9BA3AF",
  tag: "#81A1C1",
  name: "#81A1C1",
  selector: "#88C0D0",
};

interface CodeSpan {
  text: string;
  color: string;
}

function parseHljsHtmlToLines(html: string): CodeSpan[][] {
  const defaultColor = "#E5E9F0";
  const colorStack: string[] = [defaultColor];
  const rawSpans: CodeSpan[] = [];

  const tokenRegex = /(<span class="([^"]+)">|<\/span>|[^<]+)/g;
  let match: RegExpExecArray | null;

  const decodeEntities = (s: string) =>
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");

  while ((match = tokenRegex.exec(html)) !== null) {
    const token = match[0];
    if (token.startsWith("<span")) {
      const cls = match[2] || "";
      const keys = cls
        .split(/\s+/)
        .map((c) => c.replace(/^hljs-/, "").split("_")[0]);
      const found = keys.find((k) => HLJS_THEME[k]);
      colorStack.push(found ? HLJS_THEME[found] : colorStack[colorStack.length - 1]);
    } else if (token === "</span>") {
      if (colorStack.length > 1) colorStack.pop();
    } else {
      rawSpans.push({
        text: decodeEntities(token),
        color: colorStack[colorStack.length - 1],
      });
    }
  }

  const lines: CodeSpan[][] = [[]];
  for (const span of rawSpans) {
    const parts = span.text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([]);
      if (parts[i].length > 0) {
        lines[lines.length - 1].push({ text: parts[i], color: span.color });
      }
    }
  }
  return lines;
}

export async function renderCodeSnapshotPng(
  code: string,
  language?: string,
  title?: string,
): Promise<{ png: Buffer; detectedLanguage: string }> {
  const trimmedCode = code.replace(/\r\n/g, "\n").trimEnd();
  const cappedLines = trimmedCode.split("\n").slice(0, 60);
  const clippedCode = cappedLines
    .map((line) => (line.length > 110 ? `${line.slice(0, 107)}...` : line))
    .join("\n");

  let highlightedHtml: string;
  let detectedLanguage: string;

  if (language && hljs.getLanguage(language)) {
    const res = hljs.highlight(clippedCode, { language });
    highlightedHtml = res.value;
    detectedLanguage = language;
  } else {
    const res = hljs.highlightAuto(clippedCode);
    highlightedHtml = res.value;
    detectedLanguage = res.language || "plaintext";
  }

  const parsedLines = parseHljsHtmlToLines(highlightedHtml);
  const maxLineLen = Math.max(...cappedLines.map((l) => l.length), 30);

  const fontSize = 14.5;
  const charW = 9.0;
  const lineH = 24;
  const outerPad = 32;
  const innerPadX = 24;
  const lineNumW = 44;
  const headerH = 42;

  const cardW = Math.min(
    1100,
    Math.max(560, Math.round(maxLineLen * charW + lineNumW + innerPadX * 2 + 28)),
  );
  const cardH = headerH + parsedLines.length * lineH + 30;
  const W = cardW + outerPad * 2;
  const H = cardH + outerPad * 2;

  const headerTitle = title || `snippet.${detectedLanguage}`;
  const langTag = detectedLanguage.toUpperCase();

  const codeRows = parsedLines
    .map((spans, idx) => {
      const y = outerPad + headerH + 22 + idx * lineH;
      const lineNum = `<text x="${outerPad + innerPadX + 24}" y="${y}" text-anchor="end" fill="#4E5561" font-family="${MONO_FONT_STACK}" font-size="${fontSize - 1.5}">${idx + 1}</text>`;
      const contentTspans = spans
        .map((s) => `<tspan fill="${s.color}">${escapeXml(s.text)}</tspan>`)
        .join("");
      const codeText = `<text x="${outerPad + innerPadX + lineNumW}" y="${y}" xml:space="preserve" font-family="${MONO_FONT_STACK}" font-size="${fontSize}">${contentTspans || " "}</text>`;
      return `${lineNum}${codeText}`;
    })
    .join("\n  ");

  // Editorial warm stone mat + deep obsidian ink plate (zero purple gradient, zero fake traffic-light dots)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="plateShadow" x="-8%" y="-8%" width="116%" height="120%">
      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#1A1815" flood-opacity="0.18"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="#EAE6DD"/>
  <rect x="${outerPad}" y="${outerPad}" width="${cardW}" height="${cardH}" rx="6" fill="#17191D" stroke="#2A2E35" stroke-width="1" filter="url(#plateShadow)"/>
  <rect x="${outerPad}" y="${outerPad}" width="${cardW}" height="${headerH}" rx="6" fill="#1E2127"/>
  <rect x="${outerPad}" y="${outerPad + headerH - 6}" width="${cardW}" height="6" fill="#1E2127"/>
  <line x1="${outerPad}" y1="${outerPad + headerH}" x2="${outerPad + cardW}" y2="${outerPad + headerH}" stroke="#2B3038" stroke-width="1"/>
  <text x="${outerPad + innerPadX}" y="${outerPad + 26}" fill="#E5E9F0" font-family="${MONO_FONT_STACK}" font-size="13" font-weight="700">${escapeXml(headerTitle)}</text>
  <text x="${outerPad + cardW - innerPadX}" y="${outerPad + 26}" text-anchor="end" fill="#7D8590" font-family="${MONO_FONT_STACK}" font-size="11" font-weight="700" letter-spacing="1">${escapeXml(langTag)}</text>
  <line x1="${outerPad + innerPadX + 34}" y1="${outerPad + headerH + 10}" x2="${outerPad + innerPadX + 34}" y2="${outerPad + cardH - 14}" stroke="#252932" stroke-width="1"/>
  ${codeRows}
</svg>`;

  const png = await renderSvgToPng(svg, 144);
  return { png, detectedLanguage };
}

// ============================================================================
// 6. Diagram Renderer (!diagram via kroki.io + mermaid.ink fallback)
// ============================================================================

export type DiagramType = "mermaid" | "plantuml" | "graphviz" | "d2";

export function normalizeDiagramType(raw?: string): DiagramType | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "mermaid" || cleaned === "mmd") return "mermaid";
  if (cleaned === "plantuml" || cleaned === "puml") return "plantuml";
  if (cleaned === "graphviz" || cleaned === "dot") return "graphviz";
  if (cleaned === "d2") return "d2";
  return null;
}

export interface DiagramRenderOptions {
  /** Keep transparent PNG background instead of flattening onto solid white. */
  transparent?: boolean;
}

export async function finalizeDiagramPng(
  rawPng: Buffer,
  options?: DiagramRenderOptions,
): Promise<Buffer> {
  const transparent = Boolean(options?.transparent);
  if (transparent) {
    return sharp(rawPng)
      .ensureAlpha()
      .extend({
        top: 24,
        bottom: 24,
        left: 24,
        right: 24,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
  }

  return sharp(rawPng)
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .extend({
      top: 32,
      bottom: 32,
      left: 32,
      right: 32,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    })
    .png()
    .toBuffer();
}

export async function renderDiagramPng(
  source: string,
  diagramType: DiagramType = "mermaid",
  options?: DiagramRenderOptions,
): Promise<Buffer> {
  const cleaned = source.trim();
  if (!cleaned) {
    throw new Error("Kode diagram tidak boleh kosong.");
  }

  try {
    const resp = await axios.post<ArrayBuffer>(
      `https://kroki.io/${diagramType}/png`,
      cleaned,
      {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
        responseType: "arraybuffer",
        timeout: 15000,
      },
    );
    const buf = Buffer.from(resp.data);
    if (buf.length > 100) {
      return finalizeDiagramPng(buf, options);
    }
  } catch (krokiErr) {
    if (diagramType !== "mermaid") {
      throw new Error(
        `Gagal merender diagram ${diagramType} via kroki.io. Pastikan sintaks diagram valid.`,
      );
    }
    // Fallback to mermaid.ink for Mermaid diagrams
    const encoded = Buffer.from(cleaned, "utf-8").toString("base64url");
    const bgParam = options?.transparent ? "" : "&bgColor=ffffff";
    try {
      const resp = await axios.get<ArrayBuffer>(
        `https://mermaid.ink/img/${encoded}?type=png${bgParam}`,
        { responseType: "arraybuffer", timeout: 15000 },
      );
      const buf = Buffer.from(resp.data);
      if (buf.length > 100) {
        return finalizeDiagramPng(buf, options);
      }
    } catch {
      throw new Error(
        `Gagal merender diagram Mermaid (${krokiErr instanceof Error ? krokiErr.message : "syntax/network error"}). Cek kembali sintaks Mermaid kamu.`,
      );
    }
  }

  throw new Error("Gagal merender diagram: hasil gambar kosong.");
}

// ============================================================================
// 7. Word Cloud Renderer (!wordcloud)
// ============================================================================

export interface WordFrequency {
  word: string;
  count: number;
}

// Restrained editorial print ink hierarchy (charcoal + vermilion + deep teal + warm umber + stone)
function pickEditorialWordColor(rank: number): string {
  if (rank === 0) return "#C2410C"; // signature vermilion focal word
  if (rank <= 2) return "#161614"; // primary charcoal ink
  if (rank <= 6) return "#0F5156"; // deep slate teal
  if (rank <= 14) return "#2C2A26"; // secondary charcoal
  if (rank <= 26) return "#5C564D"; // warm umber
  return "#8E877B"; // quiet archival stone
}

interface PlacedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function boxesOverlap(a: PlacedBox, b: PlacedBox, padding = 6): boolean {
  return !(
    a.x + a.w + padding < b.x ||
    b.x + b.w + padding < a.x ||
    a.y + a.h + padding < b.y ||
    b.y + b.h + padding < a.y
  );
}

export async function renderWordCloudPng(
  words: WordFrequency[],
  title: string,
  subtitle: string,
): Promise<Buffer> {
  const W = 980;
  const H = 640;
  const pad = 40;
  const headerH = 98;
  const centerX = W / 2;
  const centerY = headerH + (H - headerH - 26) / 2;

  const topWords = words.slice(0, 65);
  const maxCount = topWords[0]?.count || 1;
  const minCount = topWords[topWords.length - 1]?.count || 1;

  const placed: PlacedBox[] = [];
  const wordElements: string[] = [];

  topWords.forEach((item, idx) => {
    const norm =
      maxCount === minCount
        ? 1
        : Math.pow((item.count - minCount) / (maxCount - minCount), 0.72);
    const fontSize = Math.round(15 + norm * 54);
    const estW = Math.round(item.word.length * fontSize * 0.6) + 10;
    const estH = Math.round(fontSize * 1.12);

    let chosenBox: PlacedBox | null = null;
    for (let step = 0; step < 1100; step++) {
      const angle = step * 0.32;
      const radius = 2.6 * angle;
      const cx = centerX + radius * Math.cos(angle) * 1.42;
      const cy = centerY + radius * Math.sin(angle) * 0.86;

      const candidate: PlacedBox = {
        x: cx - estW / 2,
        y: cy - estH / 2,
        w: estW,
        h: estH,
      };

      if (
        candidate.x < pad ||
        candidate.y < headerH + 14 ||
        candidate.x + candidate.w > W - pad ||
        candidate.y + candidate.h > H - 40
      ) {
        continue;
      }

      let collides = false;
      for (const box of placed) {
        if (boxesOverlap(candidate, box, 6)) {
          collides = true;
          break;
        }
      }

      if (!collides) {
        chosenBox = candidate;
        break;
      }
    }

    if (chosenBox) {
      placed.push(chosenBox);
      const color = pickEditorialWordColor(idx);
      const textX = chosenBox.x + chosenBox.w / 2;
      const textY = chosenBox.y + chosenBox.h * 0.8;
      const weight = idx <= 6 ? "700" : idx <= 20 ? "600" : "400";
      wordElements.push(
        `<text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle" fill="${color}" font-family="${SANS_FONT_STACK}" font-size="${fontSize}" font-weight="${weight}" letter-spacing="${fontSize >= 42 ? "-1" : "0"}">${escapeXml(item.word)}</text>`,
      );
    }
  });

  const top3Text = topWords
    .slice(0, 3)
    .map((w) => `${w.word} (${w.count})`)
    .join("  •  ");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#F7F5F0"/>
  <rect x="0" y="0" width="${W}" height="5" fill="#C2410C"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="#E0DCD2" stroke-width="1"/>

  <text x="${pad}" y="36" fill="#7A7469" font-family="${SANS_FONT_STACK}" font-size="11" font-weight="700" letter-spacing="1.4">CONVERSATION INDEX</text>
  <text x="${pad}" y="68" fill="#161614" font-family="${SANS_FONT_STACK}" font-size="28" font-weight="700">${escapeXml(title)}</text>
  <text x="${W - pad}" y="66" text-anchor="end" fill="#6B665E" font-family="${SANS_FONT_STACK}" font-size="12.5">${escapeXml(subtitle)}</text>
  <line x1="${pad}" y1="86" x2="${W - pad}" y2="86" stroke="#DDD8CE" stroke-width="1"/>

  ${wordElements.join("\n  ")}

  <line x1="${pad}" y1="${H - 34}" x2="${W - pad}" y2="${H - 34}" stroke="#E5E1D8" stroke-width="1"/>
  <text x="${pad}" y="${H - 14}" fill="#8C867B" font-family="${MONO_FONT_STACK}" font-size="10.5">TOP: ${escapeXml(top3Text)}</text>
</svg>`;

  return renderSvgToPng(svg, 144);
}
