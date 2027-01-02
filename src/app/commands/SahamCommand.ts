import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  fetchStockSeries,
  formatStockSummary,
  parseStockRange,
  renderStockChartPng,
  StockRangeKey,
} from "../../domain/services/FinanceService.js";
import { sendReplyButtons } from "../../shared/utils/interactiveHelper.js";

const RANGE_BUTTON_ORDER: StockRangeKey[] = ["1w", "1m", "3m", "1y"];

export function buildSahamRangeButtons(
  ticker: string,
  activeRange: StockRangeKey,
  marketHint?: "id" | "us",
): Array<{ id: string; text: string }> {
  const flag = marketHint === "id" ? " --id" : marketHint === "us" ? " --us" : "";
  return RANGE_BUTTON_ORDER.filter((r) => r !== activeRange)
    .slice(0, 3)
    .map((r) => ({
      id: `cmd:saham ${ticker} ${r}${flag}`,
      text: `📊 ${r.toUpperCase()}`,
    }));
}

export class SahamCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "saham",
    aliases: ["stock", "stocks", "idx", "ihsg"],
    description: "Cek harga dan grafik saham IDX, saham US, kripto, atau IHSG.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}saham <ticker> [rentang] — Harga & grafik PNG
• Rentang: \`1w\`, \`1m\` (default), \`3m\`, \`6m\`, \`1y\`, \`ytd\`
• Paksa pasar: \`--id\` (IDX .JK) atau \`--us\` (US)

*Contoh:*
${BotConfig.prefix}saham BBCA
${BotConfig.prefix}saham BBRI 6m
${BotConfig.prefix}saham NVDA 1y
${BotConfig.prefix}saham IHSG 3m
${BotConfig.prefix}saham BTC 1m`,
    category: "utility",
    commandClass: SahamCommand,
    cooldown: 8000,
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
        text: SahamCommand.commandInfo.helpText || "",
      });
      return;
    }

    let marketHint: "id" | "us" | undefined;
    let rangeKey: StockRangeKey = "1m";
    let ticker = "";

    for (const token of args) {
      const lower = token.toLowerCase();
      if (lower === "--id" || lower === "--idx") {
        marketHint = "id";
      } else if (lower === "--us") {
        marketHint = "us";
      } else {
        const parsedRange = parseStockRange(token);
        if (parsedRange && ticker) {
          rangeKey = parsedRange;
        } else if (!ticker) {
          ticker = token;
        }
      }
    }

    if (!ticker) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Masukkan kode ticker! Contoh: *${BotConfig.prefix}saham BBCA 3m*`,
      });
      return;
    }

    try {
      const series = await fetchStockSeries(ticker, rangeKey, marketHint);
      const [chartPng, caption] = await Promise.all([
        renderStockChartPng(series),
        Promise.resolve(formatStockSummary(series)),
      ]);

      await sendReplyButtons(sock, jid, {
        image: chartPng,
        body: caption,
        footer: "Ganti rentang grafik",
        buttons: buildSahamRangeButtons(ticker.toUpperCase(), rangeKey, marketHint),
        fallbackText: caption,
      });
    } catch (error) {
      log.error("Error in !saham command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal mengambil data saham."}`,
      });
    }
  }
}
