import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  formatGameDealsMessage,
  searchGameDeals,
} from "../../domain/services/GameDealsService.js";
import { sendOfferCard } from "../../shared/utils/interactiveHelper.js";

export class DiskonCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "diskon",
    aliases: ["deals", "gamedeals", "promo"],
    description: "Cari diskon game PC terbaru (Steam, GOG, Epic, Humble) beserta estimasi IDR.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}diskon — Top diskon game PC terbaik hari ini (kartu promo + tombol salin)
• ${BotConfig.prefix}diskon <nama game> — Cari promo untuk game tertentu
• ${BotConfig.prefix}diskon --text [nama game] — Tampilkan daftar teks biasa

*Contoh:*
${BotConfig.prefix}diskon
${BotConfig.prefix}diskon cyberpunk
${BotConfig.prefix}diskon witcher 3`,
    category: "utility",
    commandClass: DiskonCommand,
    cooldown: 5000,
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

    if (args[0]?.toLowerCase() === "help") {
      await sock.sendMessage(jid, {
        text: DiskonCommand.commandInfo.helpText || "",
      });
      return;
    }

    const forceText = args.some((a) => a.toLowerCase() === "--text");
    const query =
      args
        .filter((a) => a.toLowerCase() !== "--text")
        .join(" ")
        .trim() || undefined;

    try {
      const { deals, usdIdrRate } = await searchGameDeals(query, 7);
      const formatted = formatGameDealsMessage(deals, usdIdrRate, query);

      if (forceText || deals.length === 0) {
        await sock.sendMessage(jid, { text: formatted });
        return;
      }

      const top = deals[0];
      await sendOfferCard(sock, jid, {
        offerTitle: `${top.title} (-${top.savingsPercent}%)`,
        body: formatted,
        footer: `${top.storeName} • CheapShark`,
        copyCode: top.dealUrl,
        copyText: "Salin Link Promo",
        url: top.dealUrl,
        urlText: "Buka Deal #1",
        fallbackText: formatted,
      });
    } catch (error) {
      log.error("Error in !diskon command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal mengambil data diskon game saat ini. Coba lagi nanti ya!`,
      });
    }
  }
}
