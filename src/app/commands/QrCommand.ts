import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  downloadMediaFromMessageOrQuote,
  getQuotedContext,
} from "../../shared/utils/mediaHelper.js";
import {
  decodeQrFromImage,
  generateQrPng,
  normalizeQrEcLevel,
  type QrErrorCorrectionLevel,
} from "../../domain/services/VisualRenderService.js";

export class QrCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "qr",
    aliases: ["qrcode", "scanqr"],
    description:
      "Buat gambar QR Code (dukung logo tengah & error correction) atau scan QR dari gambar.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}qr <teks/URL> — Buat gambar QR Code
• Kirim/Reply gambar logo + ${BotConfig.prefix}qr <teks/URL> — Buat QR Code dengan logo di tengah (otomatis EC H)
• ${BotConfig.prefix}qr --ec <L|M|Q|H> <teks/URL> — Atur level error correction (L: 7%, M: 15%, Q: 25%, H: 30%)
• Kirim/Reply gambar QR tanpa teks (${BotConfig.prefix}qr) — Scan / baca isi QR Code
• Reply teks dengan ${BotConfig.prefix}qr — Buat QR dari pesan yang di-reply

*Contoh:*
${BotConfig.prefix}qr https://example.com
${BotConfig.prefix}qr --ec H https://example.com
Kirim gambar logo dengan caption: ${BotConfig.prefix}qr https://example.com
Reply gambar QR -> ${BotConfig.prefix}qr`,
    category: "utility",
    commandClass: QrCommand,
    cooldown: 3000,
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
        text: QrCommand.commandInfo.helpText || "",
      });
      return;
    }

    let ecLevel: QrErrorCorrectionLevel | undefined;
    const textTokens: string[] = [];

    for (let i = 0; i < args.length; i++) {
      const token = args[i];
      const lower = token.toLowerCase();
      if (
        (lower === "--ec" || lower === "-e" || lower === "--level") &&
        i + 1 < args.length
      ) {
        const parsed = normalizeQrEcLevel(args[++i]);
        if (!parsed) {
          await sock.sendMessage(jid, {
            text: `${BotConfig.emoji.error} Level error correction tidak valid. Pilih: \`L\` (7%), \`M\` (15%), \`Q\` (25%), atau \`H\` (30%).`,
          });
          return;
        }
        ecLevel = parsed;
      } else if (lower.startsWith("--ec=")) {
        const parsed = normalizeQrEcLevel(token.slice(5));
        if (!parsed) {
          await sock.sendMessage(jid, {
            text: `${BotConfig.emoji.error} Level error correction tidak valid. Pilih: \`L\`, \`M\`, \`Q\`, atau \`H\`.`,
          });
          return;
        }
        ecLevel = parsed;
      } else {
        textTokens.push(token);
      }
    }

    const inputText = textTokens.join(" ").trim();

    try {
      const media = await downloadMediaFromMessageOrQuote(
        msg,
        jid,
        sock,
        ["image", "sticker"],
        10 * 1024 * 1024,
      );

      // Mode 1: Image/sticker attached or quoted WITHOUT text -> Scan/Decode QR
      if (!inputText && !ecLevel && media) {
        const decoded = await decodeQrFromImage(media.buffer);
        if (!decoded) {
          await sock.sendMessage(jid, {
            text: `${BotConfig.emoji.error} QR Code tidak terdeteksi pada gambar tersebut. Pastikan gambar jelas dan tidak terlalu buram.`,
          });
          return;
        }
        await sock.sendMessage(jid, {
          text: `🔍 *Hasil Scan QR Code:*\n\n${decoded}`,
        });
        return;
      }

      // Mode 2: Generate QR (optionally with attached/quoted image as center logo)
      const quoted = getQuotedContext(msg);
      const content = inputText || quoted?.text || "";
      if (!content) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Masukkan teks/URL untuk membuat QR (bisa sambil lampirkan/reply gambar untuk logo tengah), atau kirim/reply gambar QR tanpa teks untuk di-scan.\nContoh: *${BotConfig.prefix}qr --ec H https://example.com*`,
        });
        return;
      }

      if (content.length > 2000) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Teks terlalu panjang untuk QR Code (maksimal 2000 karakter).`,
        });
        return;
      }

      const logoBuffer = media ? media.buffer : null;
      const effectiveEc: QrErrorCorrectionLevel =
        ecLevel ?? (logoBuffer ? "H" : "M");

      const qrPng = await generateQrPng(content, {
        errorCorrectionLevel: effectiveEc,
        logoBuffer,
      });

      const metaParts = [`EC: ${effectiveEc}`];
      if (logoBuffer) metaParts.push("Logo tengah");

      await sock.sendMessage(jid, {
        image: qrPng,
        caption: `📱 *QR Code* (${metaParts.join(" • ")})\n${content.length > 180 ? `${content.slice(0, 180)}...` : content}`,
      });
    } catch (error) {
      log.error("Error in !qr command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal memproses QR Code."}`,
      });
    }
  }
}
