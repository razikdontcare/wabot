import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  buildMediaMessageContent,
  extractPlainTextFromMessage,
  getQuotedContext,
} from "../../shared/utils/mediaHelper.js";
import {
  DiagramType,
  normalizeDiagramType,
  renderDiagramPng,
} from "../../domain/services/VisualRenderService.js";

function unwrapFence(raw: string): { code: string; fenceType?: DiagramType } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```$/);
  if (match) {
    return {
      fenceType: normalizeDiagramType(match[1]) ?? undefined,
      code: match[2].trim(),
    };
  }
  return { code: trimmed };
}

export class DiagramCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "diagram",
    aliases: ["mermaid", "flowchart"],
    description:
      "Render kode Mermaid, PlantUML, Graphviz, atau D2 menjadi gambar/dokumen PNG.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}diagram <kode mermaid> — Render diagram dengan background putih (default)
• ${BotConfig.prefix}diagram --type <mermaid|plantuml|graphviz|d2> <kode> — Pilih engine diagram
• ${BotConfig.prefix}diagram --nobg <kode> — Render tanpa background (transparan; alias: --transparent)
• ${BotConfig.prefix}diagram --doc <kode> — Kirim sebagai dokumen PNG kualitas penuh tanpa kompresi WA (alias: --file)
• Reply pesan berisi kode diagram dengan ${BotConfig.prefix}diagram [--doc] [--nobg]

*Contoh:*
${BotConfig.prefix}diagram graph TD
  A[User] --> B[WhatsApp Bot]
  B --> C[Diagram PNG]
${BotConfig.prefix}diagram --doc --nobg graph LR; A-->B`,
    category: "utility",
    commandClass: DiagramCommand,
    cooldown: 10000,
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
        text: DiagramCommand.commandInfo.helpText || "",
      });
      return;
    }

    const rawMsgText = extractPlainTextFromMessage(msg.message);
    let body = rawMsgText.replace(/^\S+\s*/, "");
    let explicitType: DiagramType | null = null;
    let transparent = false;
    let asDocument = false;

    // Parse leading flags in any order without altering diagram newlines/indentation
    while (body.startsWith("-")) {
      const typeMatch = body.match(/^(?:--type|-t)(?:=|\s+)([a-zA-Z0-9_-]+)\s*/i);
      if (typeMatch) {
        explicitType = normalizeDiagramType(typeMatch[1]);
        if (!explicitType) {
          await sock.sendMessage(jid, {
            text: `${BotConfig.emoji.error} Tipe diagram tidak dikenal: *${typeMatch[1]}*. Pilih: \`mermaid\`, \`plantuml\`, \`graphviz\`, atau \`d2\`.`,
          });
          return;
        }
        body = body.slice(typeMatch[0].length);
        continue;
      }

      const nobgMatch = body.match(/^(?:--nobg|--no-bg|--transparent)\b\s*/i);
      if (nobgMatch) {
        transparent = true;
        body = body.slice(nobgMatch[0].length);
        continue;
      }

      const docMatch = body.match(/^(?:--doc|--document|--file)\b\s*/i);
      if (docMatch) {
        asDocument = true;
        body = body.slice(docMatch[0].length);
        continue;
      }

      break;
    }

    const quoted = getQuotedContext(msg);
    const rawSource = body.trim() || quoted?.text || "";
    if (!rawSource) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Masukkan kode diagram atau reply pesan berisi kode diagram!\nContoh:\n*${BotConfig.prefix}diagram graph LR; A-->B; B-->C*`,
      });
      return;
    }

    const unwrapped = unwrapFence(rawSource);
    const diagramType: DiagramType =
      explicitType ?? unwrapped.fenceType ?? "mermaid";

    try {
      const png = await renderDiagramPng(unwrapped.code, diagramType, {
        transparent,
      });

      const metaParts: string[] = [diagramType];
      if (transparent) metaParts.push("transparan");
      const caption = `📐 *Diagram (${metaParts.join(" • ")})*`;

      if (asDocument) {
        await sock.sendMessage(
          jid,
          buildMediaMessageContent({
            type: "document",
            media: png,
            mimetype: "image/png",
            fileName: `diagram-${diagramType}.png`,
            caption,
            previewImage: png,
          }),
        );
        return;
      }

      await sock.sendMessage(jid, {
        image: png,
        caption,
      });
    } catch (error) {
      log.error("Error in !diagram command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal merender diagram."}`,
      });
    }
  }
}
