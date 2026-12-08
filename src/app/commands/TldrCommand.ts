import axios from "axios";
import { generateText } from "ai";
import { proto } from "baileys";
import { spawn } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { parse as parseHtml } from "node-html-parser";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { AIProviderRouterService } from "../../domain/services/AIProviderRouterService.js";
import { UserPreferenceService } from "../../domain/services/UserPreferenceService.js";
import { getMongoClient } from "../../infrastructure/config/mongo.js";
import {
  downloadMediaFromMessageOrQuote,
  getQuotedContext,
} from "../../shared/utils/mediaHelper.js";
import {
  extractTextFromDocumentBuffer,
  isSupportedAIDocument,
  MAX_AI_DOCUMENT_BYTES,
} from "../../shared/utils/documentExtractor.js";
import {
  formatResponseForWhatsApp,
  splitWhatsAppMessage,
} from "../../shared/utils/whatsapp_formatter.js";

const MAX_SOURCE_CHARS = 16000;

export function isYouTubeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      host === "youtu.be" ||
      host === "youtube.com" ||
      host.endsWith(".youtube.com")
    );
  } catch {
    return false;
  }
}

export function extractFirstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>()]+/i);
  return match ? match[0].replace(/[.,!?;:]+$/, "") : null;
}

export function parseVttToPlainText(vtt: string): string {
  const lines = vtt.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let lastLine = "";

  for (const raw of lines) {
    const line = raw.trim();
    if (
      !line ||
      line === "WEBVTT" ||
      line.startsWith("Kind:") ||
      line.startsWith("Language:") ||
      line.startsWith("NOTE") ||
      /^\d+$/.test(line) ||
      line.includes("-->")
    ) {
      continue;
    }
    const clean = line
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean || clean === lastLine) continue;
    out.push(clean);
    lastLine = clean;
  }

  return out.join(" ");
}

async function extractYouTubeContent(
  url: string,
): Promise<{ title: string; content: string; sourceLabel: string }> {
  const workDir = join(tmpdir(), `tldr-yt-${randomUUID()}`);
  await fs.mkdir(workDir, { recursive: true });
  const outTpl = join(workDir, "video");

  try {
    // Try fetching Indonesian or English subtitles first via yt-dlp
    await new Promise<void>((resolve) => {
      const proc = spawn("yt-dlp", [
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs",
        "id,en,en-orig",
        "--sub-format",
        "vtt",
        "--write-info-json",
        "--no-playlist",
        "-o",
        outTpl,
        url,
      ]);
      const timer = setTimeout(() => {
        proc.kill();
        resolve();
      }, 25000);
      proc.on("error", () => {
        clearTimeout(timer);
        resolve();
      });
      proc.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const files = await fs.readdir(workDir);
    let title = "Video YouTube";
    let description = "";

    const infoFile = files.find((f) => f.endsWith(".info.json"));
    if (infoFile) {
      try {
        const rawInfo = JSON.parse(
          await fs.readFile(join(workDir, infoFile), "utf-8"),
        ) as { title?: string; uploader?: string; description?: string };
        title = rawInfo.title || title;
        if (rawInfo.uploader) title += ` (${rawInfo.uploader})`;
        description = rawInfo.description || "";
      } catch {
        // ignore info parse failure
      }
    }

    // Prefer Indonesian subtitle, then English
    const vttFiles = files.filter((f) => f.endsWith(".vtt"));
    const preferredVtt =
      vttFiles.find((f) => /\.id(\.|-)/i.test(f)) || vttFiles[0];

    if (preferredVtt) {
      const rawVtt = await fs.readFile(join(workDir, preferredVtt), "utf-8");
      const transcript = parseVttToPlainText(rawVtt);
      if (transcript.length > 80) {
        return {
          title,
          content: `Judul: ${title}\n\nTranskrip Video:\n${transcript}`,
          sourceLabel: "Transkrip YouTube",
        };
      }
    }

    if (description.length > 80) {
      return {
        title,
        content: `Judul: ${title}\n\nDeskripsi Video (tanpa subtitle tersedia):\n${description}`,
        sourceLabel: "Deskripsi YouTube",
      };
    }

    throw new Error(
      "Video YouTube ini tidak memiliki subtitle/transkrip yang bisa diekstrak.",
    );
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function extractWebArticle(
  url: string,
): Promise<{ title: string; content: string; sourceLabel: string }> {
  const { data: html } = await axios.get<string>(url, {
    timeout: 15000,
    maxContentLength: 3 * 1024 * 1024,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    },
    responseType: "text",
  });

  const root = parseHtml(String(html));
  const title =
    root.querySelector("title")?.text?.trim() ||
    root.querySelector("h1")?.text?.trim() ||
    url;

  root
    .querySelectorAll("script, style, noscript, nav, footer, header, aside, svg")
    .forEach((el) => el.remove());

  const mainNode =
    root.querySelector("article") ||
    root.querySelector("main") ||
    root.querySelector("body") ||
    root;

  const text = mainNode.text.replace(/\s+/g, " ").trim();
  if (text.length < 80) {
    throw new Error(
      "Konten halaman terlalu sedikit atau membutuhkan JavaScript untuk dimuat.",
    );
  }

  return {
    title,
    content: `Judul: ${title}\nURL: ${url}\n\nIsi Halaman:\n${text}`,
    sourceLabel: "Artikel Web",
  };
}

export class TldrCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "tldr",
    aliases: ["ringkas", "rangkum", "summary"],
    description: "Ringkas cepat URL artikel, video YouTube, teks panjang, atau dokumen PDF/TXT dengan AI.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}tldr <URL artikel> — Ringkas isi halaman web
• ${BotConfig.prefix}tldr <URL YouTube> — Ringkas video dari subtitle/transkrip
• Reply teks panjang dengan ${BotConfig.prefix}tldr — Ringkas pesan
• Reply file PDF / TXT / MD dengan ${BotConfig.prefix}tldr — Ringkas dokumen`,
    category: "utility",
    commandClass: TldrCommand,
    cooldown: 12000,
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
        text: TldrCommand.commandInfo.helpText || "",
      });
      return;
    }

    const argText = args.join(" ").trim();
    const quoted = getQuotedContext(msg);

    let sourceContent = "";
    let sourceLabel = "Teks";
    let sourceTitle = "";

    try {
      // 1. Check direct or quoted document (PDF/txt/code)
      const doc = await downloadMediaFromMessageOrQuote(
        msg,
        jid,
        sock,
        ["document"],
        MAX_AI_DOCUMENT_BYTES,
      );

      if (doc && isSupportedAIDocument(doc.mimetype, doc.fileName)) {
        const extracted = await extractTextFromDocumentBuffer(
          doc.buffer,
          doc.mimetype,
          doc.fileName,
        );
        if (!extracted || !extracted.text.trim()) {
          throw new Error("Teks tidak dapat diekstrak dari dokumen tersebut.");
        }
        sourceContent = extracted.text;
        sourceLabel = `Dokumen (${doc.fileName || doc.mimetype})`;
        sourceTitle = doc.fileName || "Dokumen";
      } else {
        const candidateUrl =
          extractFirstUrl(argText) || extractFirstUrl(quoted?.text || "");

        if (candidateUrl) {
          if (isYouTubeUrl(candidateUrl)) {
            const yt = await extractYouTubeContent(candidateUrl);
            sourceContent = yt.content;
            sourceLabel = yt.sourceLabel;
            sourceTitle = yt.title;
          } else {
            const article = await extractWebArticle(candidateUrl);
            sourceContent = article.content;
            sourceLabel = article.sourceLabel;
            sourceTitle = article.title;
          }
        } else {
          const rawText = argText || quoted?.text || "";
          if (!rawText) {
            await sock.sendMessage(jid, {
              text: `${BotConfig.emoji.error} Kirim URL artikel/YouTube, atau reply teks/dokumen PDF dengan *${BotConfig.prefix}tldr*!`,
            });
            return;
          }
          if (rawText.length < 40) {
            await sock.sendMessage(jid, {
              text: `${BotConfig.emoji.info} Teksnya sudah sangat singkat, belum perlu diringkas.`,
            });
            return;
          }
          sourceContent = rawText;
          sourceLabel = "Pesan Teks";
        }
      }

      let preferredModel: string | null = null;
      try {
        const client = await getMongoClient();
        const prefService = new UserPreferenceService(client);
        preferredModel = await prefService.getAIModelPreference(user);
      } catch {
        // default model fallback
      }

      const route = AIProviderRouterService.getInstance().getRoutedModel({
        preferredModel,
      });

      const clipped = sourceContent.slice(0, MAX_SOURCE_CHARS);
      const { text } = await generateText({
        model: route.model,
        system:
          "Kamu adalah asisten peringkas yang sangat ringkas, akurat, dan objektif. Selalu jawab dalam Bahasa Indonesia yang enak dibaca di WhatsApp. Format: 1 kalimat inti (TL;DR), lalu 3–6 poin kunci (bullet •), dan 1 baris kesimpulan/takeaway jika relevan. Jangan mengarang informasi di luar sumber.",
        prompt: `Ringkas materi berikut (${sourceLabel}):\n\n${clipped}`,
        abortSignal: AbortSignal.timeout(60000),
      });

      const header = sourceTitle
        ? `📝 *TL;DR — ${sourceTitle}*\n_${sourceLabel}_\n\n`
        : `📝 *TL;DR (${sourceLabel})*\n\n`;

      const formatted = formatResponseForWhatsApp(`${header}${text.trim()}`);
      const chunks = splitWhatsAppMessage(formatted);
      for (const chunk of chunks) {
        await sock.sendMessage(jid, { text: chunk });
      }
    } catch (error) {
      log.error("Error in !tldr command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal meringkas konten."}`,
      });
    }
  }
}
