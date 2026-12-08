import axios from "axios";
import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { getQuotedContext } from "../../shared/utils/mediaHelper.js";
import { resolveSenderDisplayName } from "../../shared/utils/pushNameStore.js";
import { renderQuoteChatPng } from "../../domain/services/VisualRenderService.js";
import { addExif, createSticker } from "../../shared/utils/stickerProcessor.js";

export class QuoteChatCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "qc",
    aliases: ["quotechat", "fakechat"],
    description: "Buat stiker/gambar bubble quote chat ala WhatsApp.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}qc <teks> — Buat stiker quote chat dengan namamu
• Reply pesan + ${BotConfig.prefix}qc — Jadikan pesan yang di-reply sebagai stiker quote
• ${BotConfig.prefix}qc --light <teks> — Pakai tema terang (default: --dark)
• ${BotConfig.prefix}qc --img <teks> — Kirim sebagai gambar PNG (default: stiker WebP)
• ${BotConfig.prefix}qc --name "Budi" <teks> — Pakai nama pengirim kustom

*Contoh:*
${BotConfig.prefix}qc besok libur gak sih?
${BotConfig.prefix}qc --light --img Halo dunia!`,
    category: "general",
    commandClass: QuoteChatCommand,
    cooldown: 4000,
  };

  async handleCommand(
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    _sessionService: SessionService,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    void _sessionService;

    if (args[0]?.toLowerCase() === "help") {
      await sock.sendMessage(jid, {
        text: QuoteChatCommand.commandInfo.helpText || "",
      });
      return;
    }

    let theme: "dark" | "light" = "dark";
    let asImage = false;
    let customName: string | undefined;
    const textTokens: string[] = [];

    for (let i = 0; i < args.length; i++) {
      const token = args[i];
      const lower = token.toLowerCase();
      if (lower === "--light" || lower === "-l") {
        theme = "light";
      } else if (lower === "--dark" || lower === "-d") {
        theme = "dark";
      } else if (lower === "--img" || lower === "--png") {
        asImage = true;
      } else if ((lower === "--name" || lower === "-n") && i + 1 < args.length) {
        customName = args[++i].replace(/^["']|["']$/g, "");
      } else {
        textTokens.push(token);
      }
    }

    const quoted = getQuotedContext(msg);
    const inputText = textTokens.join(" ").trim() || quoted?.text || "";

    if (!inputText) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Masukkan teks atau reply sebuah pesan!\nContoh: *${BotConfig.prefix}qc Halo semua!*`,
      });
      return;
    }

    const isUsingQuotedAuthor = Boolean(quoted && textTokens.length === 0);
    const targetJid =
      isUsingQuotedAuthor && quoted?.participant
        ? quoted.participant
        : user;

    const authorName =
      customName ||
      (await resolveSenderDisplayName({
        targetJid,
        chatJid: jid,
        currentUserJid: user,
        currentMsg: msg,
        sock,
        quotedStanzaId: isUsingQuotedAuthor ? quoted?.stanzaId : undefined,
        quotedIsFromBot: isUsingQuotedAuthor && !quoted?.participant,
      }));

    let avatarBuffer: Buffer | null = null;
    if (!customName) {
      try {
        const ppUrl = await sock.profilePictureUrl(targetJid, "image");
        if (ppUrl) {
          const resp = await axios.get<ArrayBuffer>(ppUrl, {
            responseType: "arraybuffer",
            timeout: 6000,
          });
          avatarBuffer = Buffer.from(resp.data);
        }
      } catch {
        // Profile picture private or unavailable -> initials fallback
      }
    }

    try {
      const pngBuffer = await renderQuoteChatPng({
        authorName,
        text: inputText,
        avatarBuffer,
        theme,
      });

      if (asImage) {
        await sock.sendMessage(jid, {
          image: pngBuffer,
          caption: `💬 Quote Chat (${theme})`,
        });
        return;
      }

      const rawWebp = await createSticker(pngBuffer, false);
      const stickerWithExif = await addExif(rawWebp, "Quote Chat", authorName);
      await sock.sendMessage(jid, {
        sticker: Buffer.from(stickerWithExif),
      });
    } catch (error) {
      log.error("Error generating !qc:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal membuat Quote Chat. Coba lagi ya!`,
      });
    }
  }
}
