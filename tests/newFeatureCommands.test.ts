import { describe, expect, spyOn, test } from "bun:test";
import axios from "axios";
import sharp from "sharp";
import { loadBuiltinCommands } from "../src/shared/utils/commandLoader.js";
import {
  decodeQrFromImage,
  extractDominantPalette,
  finalizeDiagramPng,
  generateQrPng,
  normalizeDiagramType,
  normalizeQrEcLevel,
  renderBratAnimatedSticker,
  renderBratPng,
  renderCodeSnapshotPng,
  renderPaletteCardPng,
  renderQuoteChatPng,
  renderWordCloudPng,
} from "../src/domain/services/VisualRenderService.js";
import {
  buildCandidateSymbols,
  formatCompareSummary,
  formatStockSummary,
  parseStockRange,
  renderCompareChartPng,
  renderStockChartPng,
  type StockSeries,
} from "../src/domain/services/FinanceService.js";
import {
  formatGempaDetail,
  formatGempaList,
  getShakemapUrl,
  type BmkgGempaEntry,
} from "../src/domain/services/GempaService.js";
import {
  formatGameDealsMessage,
  GAME_DEALS_USER_AGENT,
  searchGameDeals,
} from "../src/domain/services/GameDealsService.js";
import {
  daysBetweenIsoDates,
  formatHolidayResponse,
  formatIndonesianHolidayDate,
} from "../src/domain/services/HolidayService.js";
import {
  formatSecondsClock,
  parseMediaTimestamp,
} from "../src/app/commands/TrimCommand.js";
import { tokenizeForWordCloud } from "../src/app/commands/WordCloudCommand.js";
import {
  extractFirstUrl,
  isYouTubeUrl,
  parseVttToPlainText,
} from "../src/app/commands/TldrCommand.js";
import { createNativeFeatureTools } from "../src/shared/utils/ai_feature_tools.js";
import {
  clearPushNameCacheForTests,
  getCachedPushName,
  rememberPushName,
  resolveMentionMap,
  resolveSenderDisplayName,
} from "../src/shared/utils/pushNameStore.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPngBuffer(buf: Buffer): boolean {
  return buf.length > 100 && buf.subarray(0, 8).equals(PNG_MAGIC);
}

describe("Built-in Command Discovery (16 new commands)", () => {
  test("loads all 16 new commands with zero name or alias collisions", async () => {
    const loaded = await loadBuiltinCommands();
    const expectedNames = [
      "qc",
      "brat",
      "qr",
      "gempa",
      "sauce",
      "diskon",
      "audiofx",
      "trim",
      "palette",
      "code",
      "diagram",
      "libur",
      "saham",
      "compare",
      "wordcloud",
      "tldr",
    ];

    const names = new Set(loaded.map((c) => c.name));
    for (const expected of expectedNames) {
      expect(names.has(expected)).toBe(true);
    }

    // Verify no duplicate command names or colliding aliases across all built-ins
    const seenTokens = new Map<string, string>();
    for (const cmd of loaded) {
      expect(seenTokens.has(cmd.name)).toBe(false);
      seenTokens.set(cmd.name, cmd.name);
      for (const alias of cmd.aliases ?? []) {
        expect(seenTokens.has(alias)).toBe(false);
        seenTokens.set(alias, cmd.name);
      }
    }
  });
});

describe("VisualRenderService (PNG & QR roundtrip)", () => {
  test("generates and decodes QR code roundtrip (plain, custom EC, and with center logo)", async () => {
    const payload = "https://whatsapp-funbot.example/test?id=42";
    const qrPng = await generateQrPng(payload, { errorCorrectionLevel: "Q" });
    expect(isPngBuffer(qrPng)).toBe(true);
    expect(await decodeQrFromImage(qrPng)).toBe(payload);

    // Build a simple test logo and verify QR with center logo still scans cleanly via EC H
    const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
      <rect width="128" height="128" fill="#0F766E"/>
      <circle cx="64" cy="64" r="34" fill="#F7F5F0"/>
    </svg>`;
    const logoBuf = await sharp(Buffer.from(logoSvg)).png().toBuffer();

    const qrWithLogo = await generateQrPng(payload, { logoBuffer: logoBuf });
    expect(isPngBuffer(qrWithLogo)).toBe(true);
    expect(await decodeQrFromImage(qrWithLogo)).toBe(payload);

    expect(normalizeQrEcLevel("low")).toBe("L");
    expect(normalizeQrEcLevel("h")).toBe("H");
    expect(normalizeQrEcLevel("invalid")).toBeNull();
  });

  test("renders Quote Chat PNG in dark and light themes", async () => {
    const darkPng = await renderQuoteChatPng({
      authorName: "Raka",
      text: "Besok libur gak sih? Aku udah capek ngoding dari pagi.",
      theme: "dark",
    });
    const lightPng = await renderQuoteChatPng({
      authorName: "Sinta",
      text: "Gas ngopi dulu!",
      theme: "light",
    });

    expect(isPngBuffer(darkPng)).toBe(true);
    expect(isPngBuffer(lightPng)).toBe(true);
  });

  test("renders Brat 512x512 PNG and animated WebP with exact frame count & ms delays", async () => {
    const png = await renderBratPng("lorem ipsum dolor");
    expect(isPngBuffer(png)).toBe(true);
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(512);

    const animWebp = await renderBratAnimatedSticker("lorem ipsum dolor sit amet");
    expect(animWebp.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(animWebp.subarray(8, 12).toString("ascii")).toBe("WEBP");

    // Parse ANMF chunks to assert exact 5 frames and exact ms durations (no trailing 40ms frame)
    const durations: number[] = [];
    let offset = 12;
    while (offset + 8 <= animWebp.length) {
      const fourCC = animWebp.subarray(offset, offset + 4).toString("ascii");
      const size = animWebp.readUInt32LE(offset + 4);
      if (fourCC === "ANMF" && offset + 8 + 15 <= animWebp.length) {
        const p = offset + 8;
        // Bytes 12..14 of ANMF payload store 24-bit LE frame duration in ms
        const ms =
          animWebp[p + 12] | (animWebp[p + 13] << 8) | (animWebp[p + 14] << 16);
        durations.push(ms);
      }
      offset += 8 + size + (size % 2);
    }

    expect(durations).toEqual([420, 420, 420, 420, 1600]);
  });

  test("extracts dominant colors and renders palette swatch card", async () => {
    // Create a clean two-tone test PNG (red left half, blue right half)
    const testSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">
      <rect x="0" y="0" width="60" height="60" fill="#ff0000"/>
      <rect x="60" y="0" width="60" height="60" fill="#0000ff"/>
    </svg>`;
    const testImg = await sharp(Buffer.from(testSvg)).png().toBuffer();

    const colors = await extractDominantPalette(testImg, 4);
    expect(colors.length).toBeGreaterThanOrEqual(2);
    const hexes = colors.map((c) => c.hex);
    expect(hexes.some((h) => h.startsWith("#FF") || h.startsWith("#FE"))).toBe(true);
    expect(hexes.some((h) => h.endsWith("FF") || h.endsWith("FE"))).toBe(true);

    const cardPng = await renderPaletteCardPng(colors);
    expect(isPngBuffer(cardPng)).toBe(true);
  });

  test("renders syntax-highlighted code snapshot PNG", async () => {
    const { png, detectedLanguage } = await renderCodeSnapshotPng(
      `export function add(a: number, b: number): number {\n  return a + b;\n}`,
      "ts",
      "math.ts",
    );
    expect(detectedLanguage).toBe("ts");
    expect(isPngBuffer(png)).toBe(true);
  });

  test("normalizes diagram types and flattens transparent diagrams to solid white unless transparent=true", async () => {
    expect(normalizeDiagramType("mermaid")).toBe("mermaid");
    expect(normalizeDiagramType("puml")).toBe("plantuml");
    expect(normalizeDiagramType("dot")).toBe("graphviz");
    expect(normalizeDiagramType("d2")).toBe("d2");
    expect(normalizeDiagramType("unknown")).toBeNull();

    // Transparent 20x20 PNG with a single dark line in the middle
    const transparentRaw = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><line x1="0" y1="10" x2="20" y2="10" stroke="#000" stroke-width="2"/></svg>`,
      ),
    )
      .png()
      .toBuffer();

    const flattened = await finalizeDiagramPng(transparentRaw);
    const flatMeta = await sharp(flattened).metadata();
    expect(flatMeta.hasAlpha).toBe(false);
    // Corner pixel of flattened interior should be solid white (255, 255, 255)
    const flatPixel = await sharp(flattened)
      .extract({ left: 32, top: 32, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect([flatPixel[0], flatPixel[1], flatPixel[2]]).toEqual([255, 255, 255]);

    const keptTransparent = await finalizeDiagramPng(transparentRaw, {
      transparent: true,
    });
    const transMeta = await sharp(keptTransparent).metadata();
    expect(transMeta.hasAlpha).toBe(true);
    const transPixel = await sharp(keptTransparent)
      .extract({ left: 24, top: 24, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(transPixel[3]).toBe(0);
  });

  test("tokenizes messages for wordcloud and renders PNG", async () => {
    const freqs = tokenizeForWordCloud([
      "!wordcloud 7d",
      "https://example.com/test",
      "kopi malam enak banget ngoding kopi",
      "ngoding terus kopi hitam mantap",
      "kopi susu ngoding santai deploy server docker",
    ]);

    expect(freqs[0]?.word).toBe("kopi");
    expect(freqs[0]?.count).toBe(4);
    expect(freqs.some((f) => f.word === "banget")).toBe(false); // stopword filtered
    expect(freqs.some((f) => f.word.includes("http"))).toBe(false);

    const png = await renderWordCloudPng(
      freqs,
      "Word Cloud",
      "7 hari terakhir • 5 pesan",
    );
    expect(isPngBuffer(png)).toBe(true);
  });
});

describe("FinanceService (Ticker resolution & Chart PNGs)", () => {
  test("resolves IDX, US, IHSG, and crypto ticker candidates cleanly", () => {
    expect(buildCandidateSymbols("BBCA")).toEqual(["BBCA.JK", "BBCA"]);
    expect(buildCandidateSymbols("NVDA")).toEqual(["NVDA", "NVDA.JK"]);
    expect(buildCandidateSymbols("IHSG")).toEqual(["^JKSE"]);
    expect(buildCandidateSymbols("BTC")).toEqual(["BTC-USD"]);
    expect(buildCandidateSymbols("GOTO", "id")).toEqual(["GOTO.JK", "GOTO"]);
    expect(buildCandidateSymbols("BBCA", "us")).toEqual(["BBCA", "BBCA.JK"]);
    expect(parseStockRange("6m")).toBe("6m");
    expect(parseStockRange("1tahun")).toBe("1y");
  });

  test("renders single stock and multi-ticker compare chart PNGs", async () => {
    const now = Math.floor(Date.now() / 1000);
    const makeSeries = (symbol: string, start: number, step: number): StockSeries => ({
      symbol,
      shortName: `${symbol} Corp`,
      currency: "IDR",
      exchangeName: "JKT",
      rangeKey: "1m",
      rangeLabel: "1 Bulan",
      regularMarketPrice: start + step * 9,
      previousClose: start + step * 8,
      dayChange: step,
      dayChangePercent: (step / (start + step * 8)) * 100,
      periodStartPrice: start,
      periodChangePercent: ((step * 9) / start) * 100,
      periodHigh: Math.max(start, start + step * 9),
      periodLow: Math.min(start, start + step * 9),
      points: Array.from({ length: 10 }, (_, i) => ({
        timestamp: now - (9 - i) * 86400,
        close: start + step * i,
      })),
    });

    const bbca = makeSeries("BBCA.JK", 9000, 100);
    const bbri = makeSeries("BBRI.JK", 5000, -40);

    expect(formatStockSummary(bbca)).toContain("BBCA.JK");
    expect(formatCompareSummary([bbca, bbri])).toContain("🥇");

    const singlePng = await renderStockChartPng(bbca);
    const comparePng = await renderCompareChartPng([bbca, bbri]);
    expect(isPngBuffer(singlePng)).toBe(true);
    expect(isPngBuffer(comparePng)).toBe(true);
  });
});

describe("Info, Media & TLDR helpers", () => {
  test("formats BMKG gempa detail and list", () => {
    const sample: BmkgGempaEntry = {
      Tanggal: "08 Des 2026",
      Jam: "14:22:10 WIB",
      DateTime: "2026-12-08T07:22:10+00:00",
      Lintang: "7.21 LS",
      Bujur: "106.50 BT",
      Magnitude: "5.4",
      Kedalaman: "12 km",
      Wilayah: "Pusat gempa berada di laut 40 km BaratDaya Sukabumi",
      Potensi: "Tidak berpotensi tsunami",
      Dirasakan: "III-IV Sukabumi, II-III Bandung",
      Shakemap: "20261208142210.mmi.jpg",
    };

    expect(getShakemapUrl(sample.Shakemap)).toBe(
      "https://static.bmkg.go.id/DataMKG/TEWS/20261208142210.mmi.jpg",
    );
    expect(formatGempaDetail(sample)).toContain("M 5.4");
    expect(formatGempaDetail(sample, { isAlert: true })).toContain("PERINGATAN GEMPA BARU");
    expect(formatGempaList([sample], "Test")).toContain("Sukabumi");
  });

  test("formats CheapShark deals with IDR estimate", () => {
    const msg = formatGameDealsMessage(
      [
        {
          dealId: "abc123",
          title: "Cyberpunk 2077",
          storeName: "Steam",
          salePriceUsd: 19.99,
          normalPriceUsd: 59.99,
          savingsPercent: 67,
          metacriticScore: 86,
          steamRatingPercent: 85,
          dealUrl: "https://www.cheapshark.com/redirect?dealID=abc123",
        },
      ],
      16000,
      "cyberpunk",
    );
    expect(msg).toContain("Cyberpunk 2077");
    expect(msg).toContain("-67%");
    expect(msg).toContain("Rp");
  });

  test("searchGameDeals sends descriptive User-Agent header to CheapShark", async () => {
    const calls: Array<{ url: string; userAgent?: string }> = [];
    const spy = spyOn(axios, "get").mockImplementation(async (url, config) => {
      const headers = (config?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(url), userAgent: headers["User-Agent"] });
      if (String(url).includes("/stores")) {
        return { data: [{ storeID: "1", storeName: "Steam", isActive: 1 }] } as never;
      }
      if (String(url).includes("open.er-api.com")) {
        return { data: { rates: { IDR: 16200 } } } as never;
      }
      return {
        data: [
          {
            dealID: "d1",
            title: "Portal 2",
            storeID: "1",
            salePrice: "1.99",
            normalPrice: "9.99",
            savings: "80",
          },
        ],
      } as never;
    });

    try {
      const result = await searchGameDeals("portal", 1);
      expect(result.deals).toHaveLength(1);
      expect(result.deals[0]?.storeName).toBe("Steam");
      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const call of calls) {
        expect(call.userAgent).toBe(GAME_DEALS_USER_AGENT);
      }
    } finally {
      spy.mockRestore();
    }
  });

  test("formats Indonesian holidays with accurate countdown", () => {
    expect(daysBetweenIsoDates("2026-12-09", "2026-12-25")).toBe(16);
    expect(formatIndonesianHolidayDate("2026-08-17")).toContain("17 Agustus 2026");

    const text = formatHolidayResponse(
      [
        { date: "2026-08-17", name: "Hari Kemerdekaan RI", isNationalHoliday: true },
        { date: "2026-12-25", name: "Hari Raya Natal", isNationalHoliday: true },
      ],
      2026,
      { upcomingOnly: true, todayIso: "2026-12-09" },
    );
    expect(text).toContain("Hari Raya Natal");
    expect(text).toContain("16 hari lagi");
  });

  test("parses trim timestamps and VTT subtitles", () => {
    expect(parseMediaTimestamp("45")).toBe(45);
    expect(parseMediaTimestamp("1:30")).toBe(90);
    expect(parseMediaTimestamp("01:02:03")).toBe(3723);
    expect(parseMediaTimestamp("bad")).toBeNull();
    expect(formatSecondsClock(95)).toBe("1:35");

    expect(isYouTubeUrl("https://youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(isYouTubeUrl("https://example.com/news")).toBe(false);
    expect(extractFirstUrl("Cek artikel ini https://example.com/a, bagus!")).toBe(
      "https://example.com/a",
    );

    const vtt = `WEBVTT
Kind: captions
Language: id

00:00:01.000 --> 00:00:03.000
Halo <c>semua</c>

00:00:03.000 --> 00:00:05.000
Halo semua

00:00:05.000 --> 00:00:08.000
Selamat datang di tutorial ini.`;
    expect(parseVttToPlainText(vtt)).toBe(
      "Halo semua Selamat datang di tutorial ini.",
    );
  });
});

describe("Native AI Feature Tools", () => {
  test("registers all 9 deferred tools with chat context and 5 data tools without", () => {
    const dataOnly = createNativeFeatureTools();
    expect(Object.keys(dataOnly).sort()).toEqual([
      "compare_stocks",
      "get_bmkg_gempa",
      "get_game_deals",
      "get_indonesian_holidays",
      "get_stock_quote",
    ]);

    const fakeSock = {
      sendMessage: async () => ({ key: { id: "msg-1" } }),
    } as unknown as WebSocketInfo;

    const full = createNativeFeatureTools({
      jid: "123@s.whatsapp.net",
      sock: fakeSock,
    });
    expect(Object.keys(full).sort()).toEqual([
      "compare_stocks",
      "get_bmkg_gempa",
      "get_game_deals",
      "get_indonesian_holidays",
      "get_stock_quote",
      "send_brat_sticker",
      "send_code_snapshot",
      "send_diagram",
      "send_qr_code",
    ]);
  });
});

describe("pushNameStore (!qc display name resolution)", () => {
  test("prioritizes cached pushName over raw LID when replying to a user", async () => {
    clearPushNameCacheForTests();
    rememberPushName(["105819471351918@lid"], "Raka Pratama");

    const fakeSock = {
      user: { id: "628000@s.whatsapp.net" },
      groupMetadata: async () => ({ participants: [] }),
    } as unknown as WebSocketInfo;

    const resolved = await resolveSenderDisplayName({
      targetJid: "105819471351918:12@lid",
      chatJid: "120363@g.us",
      currentUserJid: "628999@s.whatsapp.net",
      currentMsg: { key: {}, pushName: "Pengirim Lain" },
      sock: fakeSock,
    });

    expect(resolved).toBe("Raka Pratama");
  });

  test("resolves pushName via groupMetadata linked PN/LID when LID itself is not cached", async () => {
    clearPushNameCacheForTests();
    rememberPushName(["628123456789@s.whatsapp.net"], "Sinta");

    const fakeSock = {
      user: { id: "628000@s.whatsapp.net" },
      groupMetadata: async () => ({
        participants: [
          {
            id: "105819471351918@lid",
            phoneNumber: "628123456789@s.whatsapp.net",
          },
        ],
      }),
    } as unknown as WebSocketInfo;

    const resolved = await resolveSenderDisplayName({
      targetJid: "105819471351918@lid",
      chatJid: "120363@g.us",
      currentUserJid: "628999@s.whatsapp.net",
      currentMsg: { key: {}, pushName: "Pengirim Lain" },
      sock: fakeSock,
    });

    expect(resolved).toBe("Sinta");
  });

  test("checks LID cache first before calling lidMapping.getPNForLID, and bridges when LID misses", async () => {
    clearPushNameCacheForTests();
    let lidLookupCalls = 0;

    rememberPushName(["111111@lid"], "Budi LID");
    const fakeSock = {
      user: { id: "628000@s.whatsapp.net" },
      signalRepository: {
        lidMapping: {
          getPNForLID: async (lid: string) => {
            lidLookupCalls++;
            if (lid.startsWith("222222")) return "628555555@s.whatsapp.net";
            return null;
          },
        },
      },
      groupMetadata: async () => ({ participants: [] }),
    } as unknown as WebSocketInfo;

    // Direct LID hit must not call getPNForLID
    expect(
      await resolveSenderDisplayName({
        targetJid: "111111@lid",
        chatJid: "120363@g.us",
        currentUserJid: "628999@s.whatsapp.net",
        currentMsg: { key: {} },
        sock: fakeSock,
      }),
    ).toBe("Budi LID");
    expect(lidLookupCalls).toBe(0);

    // Cache miss on LID bridges to cached PN via local lidMapping and warms LID cache
    rememberPushName(["628555555@s.whatsapp.net"], "Dewi PN");
    expect(
      await resolveSenderDisplayName({
        targetJid: "222222@lid",
        chatJid: "120363@g.us",
        currentUserJid: "628999@s.whatsapp.net",
        currentMsg: { key: {} },
        sock: fakeSock,
      }),
    ).toBe("Dewi PN");
    expect(lidLookupCalls).toBe(1);
    expect(getCachedPushName(["222222@lid"])).toBe("Dewi PN");
  });

  test("resolveMentionMap fetches groupMetadata at most once and identifies bot vs non-bot", async () => {
    clearPushNameCacheForTests();
    let metaCalls = 0;
    rememberPushName(["628111@s.whatsapp.net"], "Andi");

    const fakeSock = {
      user: { id: "628000@s.whatsapp.net", lid: "999999@lid" },
      groupMetadata: async () => {
        metaCalls++;
        return {
          participants: [
            { id: "333333@lid", phoneNumber: "628111@s.whatsapp.net" },
            { id: "444444@lid", notify: "Citra" },
          ],
        };
      },
    } as unknown as WebSocketInfo;

    const map = await resolveMentionMap({
      mentionedJids: ["999999@lid", "333333@lid", "444444@lid", "333333:2@lid"],
      chatJid: "120363@g.us",
      currentUserJid: "628999@s.whatsapp.net",
      currentMsg: { key: {} },
      sock: fakeSock,
    });

    expect(metaCalls).toBe(1);
    expect(map.get("999999")?.isBot).toBe(true);
    expect(map.get("333333")).toMatchObject({
      displayName: "Andi",
      isBot: false,
      isResolved: true,
    });
    expect(map.get("444444")).toMatchObject({
      displayName: "Citra",
      isBot: false,
      isResolved: true,
    });
  });
});
