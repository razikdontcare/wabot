import { tool as createTool, type ToolSet } from "ai";
import { z } from "zod";
import { log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../types/types.js";
import { trackAIMessageId } from "./aiReplyTracker.js";
import {
  downloadShakemapBuffer,
  fetchFeltGempaList,
  fetchLatestGempa,
  fetchRecentGempaList,
  formatGempaDetail,
  formatGempaList,
} from "../../domain/services/GempaService.js";
import {
  formatGameDealsMessage,
  searchGameDeals,
} from "../../domain/services/GameDealsService.js";
import {
  fetchIndonesianHolidays,
  formatHolidayResponse,
  getJakartaTodayIso,
} from "../../domain/services/HolidayService.js";
import {
  fetchStockSeries,
  formatCompareSummary,
  formatStockSummary,
  renderCompareChartPng,
  renderStockChartPng,
  StockRangeKey,
  StockSeries,
} from "../../domain/services/FinanceService.js";
import {
  generateQrPng,
  renderBratAnimatedSticker,
  renderBratPng,
  renderCodeSnapshotPng,
  renderDiagramPng,
} from "../../domain/services/VisualRenderService.js";
import { addExif, createSticker } from "./stickerProcessor.js";
import { buildMediaMessageContent } from "./mediaHelper.js";
import { BotConfig } from "../../infrastructure/config/config.js";

export interface NativeToolChatContext {
  jid: string;
  sock: WebSocketInfo;
}

export const NATIVE_FEATURE_TOOL_EMOJIS: Record<string, string> = {
  get_bmkg_gempa: "🌋",
  get_game_deals: "🏷️",
  get_indonesian_holidays: "📅",
  get_stock_quote: "📈",
  compare_stocks: "📊",
  send_qr_code: "📱",
  send_diagram: "📐",
  send_code_snapshot: "💻",
  send_brat_sticker: "🟩",
};

export function createNativeFeatureTools(
  chatContext?: NativeToolChatContext,
): ToolSet {
  const sendImage = async (buffer: Buffer, caption?: string) => {
    if (!chatContext) return false;
    const sent = await chatContext.sock.sendMessage(chatContext.jid, {
      image: buffer,
      ...(caption ? { caption } : {}),
    });
    trackAIMessageId(sent?.key?.id);
    return true;
  };

  const tools: ToolSet = {
    get_bmkg_gempa: createTool({
      description:
        "Get official Indonesian earthquake data from BMKG (latest earthquake with optional shakemap image, recent M>=5.0 list, or felt earthquakes list).",
      deferLoading: true,
      inputSchema: z.object({
        mode: z
          .enum(["latest", "recent", "felt"])
          .optional()
          .default("latest")
          .describe("latest = gempa terbaru, recent = 5 gempa M>=5, felt = 5 gempa dirasakan"),
        sendShakemap: z
          .boolean()
          .optional()
          .default(false)
          .describe("When mode is latest, also send BMKG shakemap PNG directly to chat"),
      }),
      execute: async ({ mode, sendShakemap }) => {
        try {
          if (mode === "recent") {
            const list = await fetchRecentGempaList(5);
            return formatGempaList(list, "5 Gempa Terkini M ≥ 5.0 (BMKG)");
          }
          if (mode === "felt") {
            const list = await fetchFeltGempaList(5);
            return formatGempaList(list, "5 Gempa Dirasakan Terbaru (BMKG)");
          }
          const latest = await fetchLatestGempa();
          const text = formatGempaDetail(latest);
          if (sendShakemap && chatContext) {
            const shakemap = await downloadShakemapBuffer(latest.Shakemap);
            if (shakemap) {
              await sendImage(shakemap, text);
              return `Shakemap dan info gempa terbaru sudah dikirim ke chat:\n${text}`;
            }
          }
          return text;
        } catch (error) {
          log.error("AI tool get_bmkg_gempa error:", error);
          return `Gagal mengambil data BMKG: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    }),

    get_game_deals: createTool({
      description:
        "Search active PC game discounts and deals across Steam, GOG, Epic, Humble via CheapShark, including estimated IDR prices.",
      deferLoading: true,
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe("Optional game title to search. Leave empty for top deals today."),
        limit: z.number().int().min(1).max(10).optional().default(6),
      }),
      execute: async ({ query, limit }) => {
        try {
          const { deals, usdIdrRate } = await searchGameDeals(query, limit);
          return formatGameDealsMessage(deals, usdIdrRate, query);
        } catch (error) {
          log.error("AI tool get_game_deals error:", error);
          return `Gagal mencari diskon game: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    }),

    get_indonesian_holidays: createTool({
      description:
        "Get official Indonesian national holidays (hari libur nasional / tanggal merah) and countdown to the next holiday.",
      deferLoading: true,
      inputSchema: z.object({
        year: z
          .number()
          .int()
          .min(2020)
          .max(2035)
          .optional()
          .describe("Calendar year (defaults to current Jakarta year)"),
        month: z
          .number()
          .int()
          .min(1)
          .max(12)
          .optional()
          .describe("Optional month filter (1-12)"),
        upcomingOnly: z
          .boolean()
          .optional()
          .default(true)
          .describe("If true, prioritize upcoming holidays and countdown"),
      }),
      execute: async ({ year, month, upcomingOnly }) => {
        try {
          const todayIso = getJakartaTodayIso();
          const targetYear = year ?? Number(todayIso.slice(0, 4));
          const holidays = await fetchIndonesianHolidays(targetYear);
          if (holidays.length === 0) {
            return `Data hari libur nasional tahun ${targetYear} belum tersedia.`;
          }
          return formatHolidayResponse(holidays, targetYear, {
            monthFilter: month,
            upcomingOnly: month ? false : upcomingOnly,
            todayIso,
          });
        } catch (error) {
          log.error("AI tool get_indonesian_holidays error:", error);
          return `Gagal mengambil data hari libur: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    }),

    get_stock_quote: createTool({
      description:
        "Fetch stock, crypto, or index price and trend data from Yahoo Finance (supports IDX tickers like BBCA/BBRI/IHSG, US stocks like NVDA/AAPL, and crypto like BTC/ETH). Can optionally render and send a PNG price chart to chat.",
      deferLoading: true,
      inputSchema: z.object({
        ticker: z
          .string()
          .min(1)
          .describe("Ticker symbol e.g. BBCA, BBRI, IHSG, NVDA, AAPL, BTC, ETH"),
        range: z
          .enum(["1w", "1m", "3m", "6m", "1y", "ytd"])
          .optional()
          .default("1m"),
        market: z
          .enum(["id", "us"])
          .optional()
          .describe("Optional market hint: id for IDX (.JK), us for US stocks"),
        sendChart: z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, render a PNG chart and send it directly to chat"),
      }),
      execute: async ({ ticker, range, market, sendChart }) => {
        try {
          const series = await fetchStockSeries(
            ticker,
            range as StockRangeKey,
            market,
          );
          const summary = formatStockSummary(series);
          if (sendChart && chatContext) {
            const png = await renderStockChartPng(series);
            await sendImage(png, summary);
            return `Grafik dan ringkasan saham ${series.symbol} sudah dikirim ke chat.\n\n${summary}`;
          }
          return summary;
        } catch (error) {
          log.error("AI tool get_stock_quote error:", error);
          return `Gagal mengambil data saham: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    }),

    compare_stocks: createTool({
      description:
        "Compare percentage return performance of 2 to 5 stocks, indices, or cryptocurrencies over a time range. Can optionally send a comparison chart PNG to chat.",
      deferLoading: true,
      inputSchema: z.object({
        tickers: z
          .array(z.string().min(1))
          .min(2)
          .max(5)
          .describe("2 to 5 ticker symbols to compare e.g. ['BBCA', 'BBRI', 'BMRI']"),
        range: z
          .enum(["1w", "1m", "3m", "6m", "1y", "ytd"])
          .optional()
          .default("3m"),
        sendChart: z
          .boolean()
          .optional()
          .default(true)
          .describe("If true, send the comparison PNG chart directly to chat"),
      }),
      execute: async ({ tickers, range, sendChart }) => {
        try {
          const settled = await Promise.allSettled(
            tickers.map((t) => fetchStockSeries(t, range as StockRangeKey)),
          );
          const ok: StockSeries[] = [];
          const failed: string[] = [];
          settled.forEach((res, i) => {
            if (res.status === "fulfilled") ok.push(res.value);
            else failed.push(tickers[i]);
          });
          if (ok.length < 2) {
            return `Gagal membandingkan: ticker tidak ditemukan (${failed.join(", ")}).`;
          }
          const summary = formatCompareSummary(ok);
          if (sendChart && chatContext) {
            const png = await renderCompareChartPng(ok);
            await sendImage(png, summary);
            return `Grafik perbandingan (${ok.map((s) => s.symbol).join(" vs ")}) sudah dikirim ke chat.\n\n${summary}`;
          }
          return summary;
        } catch (error) {
          log.error("AI tool compare_stocks error:", error);
          return `Gagal membandingkan ticker: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    }),

    ...(chatContext
      ? {
          send_qr_code: createTool({
            description:
              "Generate a QR Code PNG image for any text or URL (with optional error correction level L/M/Q/H) and send it directly to the current WhatsApp chat.",
            deferLoading: true,
            inputSchema: z.object({
              content: z.string().min(1).max(2000),
              errorCorrectionLevel: z
                .enum(["L", "M", "Q", "H"])
                .optional()
                .default("M")
                .describe("QR error correction level: L (7%), M (15%), Q (25%), H (30%)"),
              caption: z.string().optional(),
            }),
            execute: async ({ content, errorCorrectionLevel, caption }) => {
              try {
                const png = await generateQrPng(content, {
                  errorCorrectionLevel,
                });
                await sendImage(
                  png,
                  caption ||
                    `📱 QR Code (EC: ${errorCorrectionLevel}): ${content.slice(0, 120)}`,
                );
                return `QR Code (EC: ${errorCorrectionLevel}) untuk "${content.slice(0, 80)}" berhasil dikirim ke chat.`;
              } catch (error) {
                return `Gagal membuat QR Code: ${error instanceof Error ? error.message : String(error)}`;
              }
            },
          }),

          send_diagram: createTool({
            description:
              "Render a Mermaid, PlantUML, Graphviz, or D2 diagram to PNG (solid white background by default for readability; supports transparent background and sending as lossless PNG document) and send it directly to the current WhatsApp chat.",
            deferLoading: true,
            inputSchema: z.object({
              code: z.string().min(1).describe("Diagram source code"),
              type: z
                .enum(["mermaid", "plantuml", "graphviz", "d2"])
                .optional()
                .default("mermaid"),
              transparent: z
                .boolean()
                .optional()
                .default(false)
                .describe("Set true to keep transparent background (recommended with asDocument=true)"),
              asDocument: z
                .boolean()
                .optional()
                .default(false)
                .describe("Set true to send as an uncompressed PNG document file instead of a compressed WhatsApp photo"),
              caption: z.string().optional(),
            }),
            execute: async ({ code, type, transparent, asDocument, caption }) => {
              try {
                const png = await renderDiagramPng(code, type, { transparent });
                const finalCaption =
                  caption ||
                  `📐 Diagram (${type}${transparent ? " • transparan" : ""})`;

                if (asDocument) {
                  const sent = await chatContext.sock.sendMessage(
                    chatContext.jid,
                    buildMediaMessageContent({
                      type: "document",
                      media: png,
                      mimetype: "image/png",
                      fileName: `diagram-${type}.png`,
                      caption: finalCaption,
                      previewImage: png,
                    }),
                  );
                  trackAIMessageId(sent?.key?.id);
                  return `Diagram (${type}) berhasil dikirim sebagai dokumen PNG.`;
                }

                await sendImage(png, finalCaption);
                return `Diagram (${type}) berhasil dirender dan dikirim ke chat.`;
              } catch (error) {
                return `Gagal merender diagram: ${error instanceof Error ? error.message : String(error)}`;
              }
            },
          }),

          send_code_snapshot: createTool({
            description:
              "Render syntax-highlighted source code into a sleek macOS-style PNG image card and send it directly to the current WhatsApp chat.",
            deferLoading: true,
            inputSchema: z.object({
              code: z.string().min(1),
              language: z.string().optional(),
              title: z.string().optional(),
            }),
            execute: async ({ code, language, title }) => {
              try {
                const { png, detectedLanguage } = await renderCodeSnapshotPng(
                  code,
                  language,
                  title,
                );
                await sendImage(png, `💻 Code Snapshot (${title || detectedLanguage})`);
                return `Code snapshot (${detectedLanguage}) berhasil dikirim ke chat.`;
              } catch (error) {
                return `Gagal merender code snapshot: ${error instanceof Error ? error.message : String(error)}`;
              }
            },
          }),

          send_brat_sticker: createTool({
            description:
              "Generate a Brat-style text sticker (static or animated word-by-word) and send it directly to the current WhatsApp chat.",
            deferLoading: true,
            inputSchema: z.object({
              text: z.string().min(1).max(180),
              animated: z.boolean().optional().default(false),
            }),
            execute: async ({ text, animated }) => {
              try {
                if (animated) {
                  const webp = await renderBratAnimatedSticker(text);
                  const sent = await chatContext.sock.sendMessage(
                    chatContext.jid,
                    { sticker: webp, isAnimated: true },
                  );
                  trackAIMessageId(sent?.key?.id);
                  return "Stiker animasi Brat berhasil dikirim ke chat.";
                }
                const png = await renderBratPng(text);
                const rawWebp = await createSticker(png, false);
                const withExif = await addExif(
                  rawWebp,
                  "Brat Sticker",
                  BotConfig.name,
                );
                const sent = await chatContext.sock.sendMessage(
                  chatContext.jid,
                  { sticker: Buffer.from(withExif) },
                );
                trackAIMessageId(sent?.key?.id);
                return "Stiker Brat berhasil dikirim ke chat.";
              } catch (error) {
                return `Gagal membuat stiker Brat: ${error instanceof Error ? error.message : String(error)}`;
              }
            },
          }),
        }
      : {}),
  };

  return tools;
}
