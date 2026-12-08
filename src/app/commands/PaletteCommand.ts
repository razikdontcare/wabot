import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { downloadMediaFromMessageOrQuote } from "../../shared/utils/mediaHelper.js";
import {
  extractDominantPalette,
  renderPaletteCardPng,
} from "../../domain/services/VisualRenderService.js";

export class PaletteCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "palette",
    aliases: ["palet", "colors", "warna"],
    description: "Ekstrak warna dominan (HEX & RGB) dari sebuah gambar.",
    helpText: `*Penggunaan:*
• Kirim/Reply gambar dengan ${BotConfig.prefix}palette — Ekstrak 6 warna dominan
• ${BotConfig.prefix}palette 5 — Pilih jumlah warna (3–8)

*Hasil:*
Kartu palet warna PNG lengkap dengan kode HEX, RGB, dan persentase dominasi.`,
    category: "utility",
    commandClass: PaletteCommand,
    cooldown: 5000,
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
        text: PaletteCommand.commandInfo.helpText || "",
      });
      return;
    }

    const parsedCount = Number.parseInt(args[0] || "6", 10);
    const count = Number.isFinite(parsedCount)
      ? Math.max(3, Math.min(parsedCount, 8))
      : 6;

    try {
      const media = await downloadMediaFromMessageOrQuote(msg, jid, sock, [
        "image",
        "sticker",
      ]);
      if (!media) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Kirim atau reply gambar/stiker dengan *${BotConfig.prefix}palette*!`,
        });
        return;
      }

      const colors = await extractDominantPalette(media.buffer, count);
      if (colors.length === 0) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Tidak dapat mengekstrak warna dari gambar tersebut.`,
        });
        return;
      }

      const cardPng = await renderPaletteCardPng(colors);
      const captionLines = [
        "🎨 *Palet Warna Dominan*",
        "",
        ...colors.map(
          (c, i) =>
            `${i + 1}. \`${c.hex}\` — rgb(${c.r}, ${c.g}, ${c.b}) • *${c.percentage.toFixed(1)}%*`,
        ),
      ];

      await sock.sendMessage(jid, {
        image: cardPng,
        caption: captionLines.join("\n"),
      });
    } catch (error) {
      log.error("Error in !palette command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal mengekstrak palet warna."}`,
      });
    }
  }
}
