import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { downloadMediaFromMessageOrQuote } from "../../shared/utils/mediaHelper.js";
import {
  formatSauceResult,
  searchImageSauce,
} from "../../domain/services/SauceService.js";

export class SauceCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "sauce",
    aliases: ["saucenao", "tracemoe", "whatanime"],
    description: "Cari sumber asli gambar anime, manga, atau fanart (SauceNAO + trace.moe).",
    helpText: `*Penggunaan:*
• Kirim/Reply gambar dengan ${BotConfig.prefix}sauce — Cari otomatis (SauceNAO + trace.moe)
• ${BotConfig.prefix}sauce --anime — Fokus cari adegan anime via trace.moe
• ${BotConfig.prefix}sauce --art — Fokus cari ilustrasi/fanart via SauceNAO`,
    category: "utility",
    commandClass: SauceCommand,
    cooldown: 8000,
  };

  async handleCommand(
    args: string[],
    jid: string,
    _user: string,
    sock: WebSocketInfo,
    _sessionService: SessionService,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    void _user;
    void _sessionService;

    if (args[0]?.toLowerCase() === "help") {
      await sock.sendMessage(jid, {
        text: SauceCommand.commandInfo.helpText || "",
      });
      return;
    }

    let mode: "auto" | "anime" | "art" = "auto";
    for (const arg of args) {
      const lower = arg.toLowerCase();
      if (lower === "--anime" || lower === "anime") mode = "anime";
      if (lower === "--art" || lower === "art") mode = "art";
    }

    try {
      const media = await downloadMediaFromMessageOrQuote(
        msg,
        jid,
        sock,
        ["image", "sticker"],
        10 * 1024 * 1024,
      );
      if (!media) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Kirim atau reply gambar dengan *${BotConfig.prefix}sauce*!`,
        });
        return;
      }

      const result = await searchImageSauce(media.buffer, mode);
      await sock.sendMessage(jid, {
        text: formatSauceResult(result),
      });
    } catch (error) {
      log.error("Error in !sauce command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal mencari sumber gambar."}`,
      });
    }
  }
}
