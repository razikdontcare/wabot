import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { getQuotedContext } from "../../shared/utils/mediaHelper.js";
import {
  renderBratAnimatedSticker,
  renderBratPng,
} from "../../domain/services/VisualRenderService.js";
import { addExif, createSticker } from "../../shared/utils/stickerProcessor.js";

export class BratCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "brat",
    aliases: ["bratsticker"],
    description: "Buat stiker/gambar teks gaya Brat (statis atau animasi).",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}brat <teks> — Buat stiker WebP Brat
• ${BotConfig.prefix}brat --anim <teks> — Buat stiker animasi kata-per-kata (alias: --vid)
• ${BotConfig.prefix}brat --img <teks> — Kirim sebagai gambar PNG
• Reply pesan + ${BotConfig.prefix}brat — Jadikan teks yang di-reply sebagai stiker Brat

*Contoh:*
${BotConfig.prefix}brat ngoding sampe pagi
${BotConfig.prefix}brat --anim gass tidur dulu`,
    category: "general",
    commandClass: BratCommand,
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
        text: BratCommand.commandInfo.helpText || "",
      });
      return;
    }

    let asImage = false;
    let animated = false;
    const textTokens: string[] = [];

    for (const token of args) {
      const lower = token.toLowerCase();
      if (lower === "--img" || lower === "--png") {
        asImage = true;
      } else if (
        lower === "--anim" ||
        lower === "--vid" ||
        lower === "--gif" ||
        lower === "-a"
      ) {
        animated = true;
      } else {
        textTokens.push(token);
      }
    }

    const quoted = getQuotedContext(msg);
    const inputText = textTokens.join(" ").trim() || quoted?.text || "";

    if (!inputText) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Masukkan teks atau reply pesan!\nContoh: *${BotConfig.prefix}brat lagi santai*`,
      });
      return;
    }

    try {
      if (animated && !asImage) {
        const animWebp = await renderBratAnimatedSticker(inputText);
        await sock.sendMessage(jid, {
          sticker: animWebp,
          isAnimated: true,
        });
        return;
      }

      const pngBuffer = await renderBratPng(inputText);
      if (asImage) {
        await sock.sendMessage(jid, {
          image: pngBuffer,
        });
        return;
      }

      const rawWebp = await createSticker(pngBuffer, false);
      const withExif = await addExif(rawWebp, "Brat Sticker", BotConfig.name);
      await sock.sendMessage(jid, {
        sticker: Buffer.from(withExif),
      });
    } catch (error) {
      log.error("Error generating !brat:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal membuat stiker Brat. Coba lagi ya!`,
      });
    }
  }
}
