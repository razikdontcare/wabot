import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  fetchStockSeries,
  formatCompareSummary,
  parseStockRange,
  renderCompareChartPng,
  StockRangeKey,
  StockSeries,
} from "../../domain/services/FinanceService.js";

export class CompareCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "compare",
    aliases: ["bandingkan", "cmp"],
    description: "Bandingkan performa persentase (%) 2 hingga 5 saham/kripto dalam satu grafik.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}compare <ticker1> <ticker2> [ticker3..5] [rentang]
• Rentang: \`1w\`, \`1m\`, \`3m\` (default), \`6m\`, \`1y\`, \`ytd\`

*Contoh:*
${BotConfig.prefix}compare BBCA BBRI BMRI 6m
${BotConfig.prefix}compare NVDA AAPL MSFT 1y
${BotConfig.prefix}compare BTC ETH SOL 3m`,
    category: "utility",
    commandClass: CompareCommand,
    cooldown: 10000,
  };

  async handleCommand(
    args: string[],
    jid: string,
    _user: string,
    sock: WebSocketInfo,
    _sessionService: SessionService,
    _msg: proto.IWebMessageInfo,
  ): Promise<void> {
    void _user;
    void _sessionService;
    void _msg;

    if (args.length === 0 || args[0]?.toLowerCase() === "help") {
      await sock.sendMessage(jid, {
        text: CompareCommand.commandInfo.helpText || "",
      });
      return;
    }

    let rangeKey: StockRangeKey = "3m";
    let marketHint: "id" | "us" | undefined;
    const rawTickers: string[] = [];

    for (const token of args) {
      const lower = token.toLowerCase();
      if (lower === "--id" || lower === "--idx") {
        marketHint = "id";
        continue;
      }
      if (lower === "--us") {
        marketHint = "us";
        continue;
      }
      const parsedRange = parseStockRange(token);
      if (parsedRange) {
        rangeKey = parsedRange;
        continue;
      }
      // Support comma-separated tickers like "BBCA,BBRI"
      for (const piece of token.split(",").map((s) => s.trim()).filter(Boolean)) {
        rawTickers.push(piece);
      }
    }

    const uniqueTickers = [...new Set(rawTickers.map((t) => t.toUpperCase()))].slice(0, 5);
    if (uniqueTickers.length < 2) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Masukkan minimal 2 ticker (maksimal 5) untuk dibandingkan!\nContoh: *${BotConfig.prefix}compare BBCA BBRI BMRI 6m*`,
      });
      return;
    }

    try {
      const results = await Promise.allSettled(
        uniqueTickers.map((t) => fetchStockSeries(t, rangeKey, marketHint)),
      );

      const okSeries: StockSeries[] = [];
      const failedTickers: string[] = [];

      results.forEach((res, idx) => {
        if (res.status === "fulfilled") okSeries.push(res.value);
        else failedTickers.push(uniqueTickers[idx]);
      });

      if (okSeries.length < 2) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Gagal menemukan cukup ticker yang valid (${failedTickers.join(", ")} tidak ditemukan).`,
        });
        return;
      }

      const chartPng = await renderCompareChartPng(okSeries);
      let caption = formatCompareSummary(okSeries);
      if (failedTickers.length > 0) {
        caption += `\n⚠️ _Ticker tidak ditemukan: ${failedTickers.join(", ")}_`;
      }

      await sock.sendMessage(jid, {
        image: chartPng,
        caption,
      });
    } catch (error) {
      log.error("Error in !compare command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal membandingkan ticker saat ini. Coba lagi ya!`,
      });
    }
  }
}
