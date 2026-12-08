import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  downloadMediaFromMessageOrQuote,
  extractPlainTextFromMessage,
  getQuotedContext,
} from "../../shared/utils/mediaHelper.js";
import { renderCodeSnapshotPng } from "../../domain/services/VisualRenderService.js";

function stripCodeFence(raw: string): { code: string; fencedLang?: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```$/);
  if (match) {
    return {
      fencedLang: match[1]?.trim() || undefined,
      code: match[2],
    };
  }
  return { code: raw };
}

export class CodeSnapshotCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "code",
    aliases: ["carbon", "codesnap"],
    description: "Ubah potongan kode menjadi gambar snapshot elegan (ala Carbon/Ray.so).",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}code <kode> — Render kode dengan deteksi bahasa otomatis
• ${BotConfig.prefix}code --lang ts <kode> — Tentukan bahasa (ts, js, py, go, rs, sql, bash, dll)
• ${BotConfig.prefix}code --title app.ts <kode> — Tambah judul file di header
• Reply pesan kode atau file teks dengan ${BotConfig.prefix}code

*Contoh:*
${BotConfig.prefix}code --lang python
def hello(name):
    print(f"Halo {name}!")`,
    category: "utility",
    commandClass: CodeSnapshotCommand,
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
        text: CodeSnapshotCommand.commandInfo.helpText || "",
      });
      return;
    }

    // Preserve exact newlines from the original message text
    const rawMsgText = extractPlainTextFromMessage(msg.message);
    let body = rawMsgText.replace(/^\S+\s*/, "");

    let language: string | undefined;
    let title: string | undefined;

    // Extract leading flags without destroying code indentation
    while (body.startsWith("--") || body.startsWith("-l ") || body.startsWith("-t ")) {
      const langMatch = body.match(/^(?:--lang|-l)\s+([a-zA-Z0-9_+-]+)\s*/i);
      if (langMatch) {
        language = langMatch[1].toLowerCase();
        body = body.slice(langMatch[0].length);
        continue;
      }
      const titleMatch = body.match(/^(?:--title|-t)\s+("([^"]+)"|'([^']+)'|(\S+))\s*/i);
      if (titleMatch) {
        title = titleMatch[2] || titleMatch[3] || titleMatch[4];
        body = body.slice(titleMatch[0].length);
        continue;
      }
      break;
    }

    let codeText = body.trim();

    try {
      if (!codeText) {
        // Check quoted document first (e.g. .ts, .py, .json)
        const doc = await downloadMediaFromMessageOrQuote(
          msg,
          jid,
          sock,
          ["document"],
          512 * 1024,
        );
        if (doc) {
          codeText = doc.buffer.toString("utf-8");
          if (!title && doc.fileName) title = doc.fileName;
          if (!language && doc.fileName?.includes(".")) {
            language = doc.fileName.split(".").pop()?.toLowerCase();
          }
        } else {
          const quoted = getQuotedContext(msg);
          if (quoted?.text) {
            codeText = quoted.text;
          }
        }
      }

      if (!codeText) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Masukkan kode atau reply pesan/file kode!\nContoh: *${BotConfig.prefix}code --lang js console.log("Halo")*`,
        });
        return;
      }

      const stripped = stripCodeFence(codeText);
      const finalLang = language || stripped.fencedLang;
      const { png, detectedLanguage } = await renderCodeSnapshotPng(
        stripped.code,
        finalLang,
        title,
      );

      await sock.sendMessage(jid, {
        image: png,
        caption: `💻 *Code Snapshot* (${title || detectedLanguage})`,
      });
    } catch (error) {
      log.error("Error in !code command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal merender snapshot kode."}`,
      });
    }
  }
}
