import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { getMongoClient } from "../../infrastructure/config/mongo.js";
import {
  extractPlainTextFromMessage,
  getContextInfo,
} from "../../shared/utils/mediaHelper.js";
import {
  renderWordCloudPng,
  WordFrequency,
} from "../../domain/services/VisualRenderService.js";

const STOPWORDS = new Set([
  // Indonesian common & chat stopwords
  "yang", "dan", "di", "ke", "dari", "ini", "itu", "untuk", "dengan", "pada",
  "adalah", "ada", "tidak", "tak", "nggak", "gak", "ga", "enggak", "bukan",
  "ya", "iya", "iyah", "yg", "dg", "dgn", "sama", "aja", "saja", "juga",
  "sudah", "udah", "dah", "belum", "blm", "akan", "bisa", "dapat", "mau",
  "harus", "lagi", "kalau", "kalo", "kl", "klo", "karena", "karna", "krn",
  "tapi", "tp", "tetapi", "atau", "ato", "jadi", "jd", "buat", "biar",
  "aku", "saya", "gw", "gue", "gua", "kamu", "kau", "lu", "lo", "elu",
  "dia", "mereka", "kita", "kami", "nya", "nih", "tuh", "sih", "deh",
  "dong", "kok", "kan", "lah", "kah", "pun", "mah", "banget", "bgt",
  "apa", "siapa", "mana", "kapan", "kenapa", "gimana", "bagaimana", "berapa",
  "nya", "lebih", "paling", "sangat", "semua", "tiap", "setiap", "masih",
  "hanya", "cuma", "cuman", "baru", "gitu", "gini", "kayak", "kaya", "kek",
  "emang", "memang", "malah", "padahal", "terus", "trs", "trus", "lalu",
  "selalu", "pernah", "sering", "jangan", "jgn", "tolong", "coba", "oke",
  "ok", "okay", "sip", "siap", "hehe", "haha", "wkwk", "wkwkwk", "wk",
  // English common stopwords
  "the", "and", "for", "that", "this", "with", "you", "are", "was", "were",
  "have", "has", "had", "not", "but", "what", "all", "can", "just", "from",
  "they", "your", "about", "there", "their", "will", "would", "could", "should",
  "when", "where", "which", "who", "how", "why", "out", "into", "more", "some",
  "than", "then", "them", "been", "being", "its", "it's", "i'm", "don't",
]);

export function tokenizeForWordCloud(texts: string[]): WordFrequency[] {
  const counts = new Map<string, number>();

  for (const raw of texts) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Skip bot commands
    if (/^[!/][a-zA-Z0-9_-]+/.test(trimmed)) continue;

    // Strip URLs, mentions, markdown punctuation
    const cleaned = trimmed
      .replace(/https?:\/\/\S+/gi, " ")
      .replace(/@\d+/g, " ")
      .toLowerCase();

    const tokens = cleaned.match(/[a-z0-9\u00C0-\u024F]{3,24}/g) ?? [];
    for (const token of tokens) {
      if (/^\d+$/.test(token)) continue;
      if (STOPWORDS.has(token)) continue;
      // Collapse extreme laughter variants (wkwkwkwk -> skip)
      if (/^(wk){2,}|^(ha){2,}|^(he){2,}$/.test(token)) continue;
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
}

export class WordCloudCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "wordcloud",
    aliases: ["wc", "awankata"],
    description: "Buat gambar awan kata (word cloud) dari topik yang paling sering dibahas di chat ini.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}wordcloud — Awan kata 7 hari terakhir di chat ini (Grup & DM)
• ${BotConfig.prefix}wordcloud 1d / 3d / 7d — Pilih rentang hari (1–7 hari)
• ${BotConfig.prefix}wordcloud @user — Filter pesan dari 1 anggota tertentu di grup

*Contoh:*
${BotConfig.prefix}wordcloud
${BotConfig.prefix}wordcloud 3d
${BotConfig.prefix}wordcloud @62812xxx 7d`,
    category: "general",
    commandClass: WordCloudCommand,
    cooldown: 15000,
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
        text: WordCloudCommand.commandInfo.helpText || "",
      });
      return;
    }

    let days = 7;
    for (const arg of args) {
      const m = arg.trim().toLowerCase().match(/^(\d{1,2})d?$/);
      if (m) {
        const val = Number.parseInt(m[1], 10);
        if (val >= 1 && val <= 7) days = val;
      }
    }

    const ctx = getContextInfo(msg);
    const mentionedJid = ctx?.mentionedJid?.[0];

    try {
      const mongoClient = await getMongoClient();
      const dbName =
        process.env.NODE_ENV !== "production"
          ? `${BotConfig.sessionName}_dev`
          : BotConfig.sessionName;
      const db = mongoClient.db(dbName);

      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const query: Record<string, unknown> = {
        remoteJid: jid,
        fromMe: { $ne: true },
        createdAt: { $gte: since },
      };

      if (mentionedJid) {
        const base = mentionedJid.split("@")[0];
        query.participant = { $regex: `^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(:|@)` };
      }

      const docs = await db
        .collection("messages")
        .find(query)
        .sort({ createdAt: -1 })
        .limit(1000)
        .project({ message: 1 })
        .toArray();

      const texts = docs
        .map((doc) => extractPlainTextFromMessage(doc.message as proto.IMessage))
        .filter((t) => t.trim().length > 0);

      const frequencies = tokenizeForWordCloud(texts);
      if (frequencies.length < 5) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.info} Belum cukup banyak kata dari histori ${days} hari terakhir (${docs.length} pesan ditemukan) untuk membuat word cloud.`,
        });
        return;
      }

      const scopeLabel = mentionedJid
        ? `Filter: @${mentionedJid.split("@")[0]}`
        : jid.endsWith("@g.us")
          ? "Chat Grup"
          : "Chat Pribadi";

      const png = await renderWordCloudPng(
        frequencies,
        "Word Cloud",
        `${days} hari terakhir • ${docs.length} pesan dianalisis • ${scopeLabel}`,
      );

      const top5 = frequencies
        .slice(0, 5)
        .map((w, i) => `${i + 1}. *${w.word}* (${w.count}x)`)
        .join("\n");

      await sock.sendMessage(jid, {
        image: png,
        caption: `☁️ *Word Cloud (${days} hari terakhir)*\n📊 Pesan dianalisis: ${docs.length}\n\n*Top 5 Kata Terpopuler:*\n${top5}`,
        ...(mentionedJid ? { mentions: [mentionedJid] } : {}),
      });
    } catch (error) {
      log.error("Error in !wordcloud command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal membuat word cloud saat ini. Coba lagi nanti ya!`,
      });
    }
  }
}
