import {
  downloadMediaMessage,
  normalizeMessageContent,
  readStickerPack,
  type proto,
  type WAMessage,
} from "baileys";
import type { Logger } from "pino";
import sharp from "sharp";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import {
  addMediaToStickerPack,
  buildCoverPngFromBuffer,
  buildStickerPackMessageContent,
  clearStickerPackSession,
  createStickerPackSession,
  extractEmojis,
  getStickerPackSession,
  MAX_PACK_STICKERS,
  touchStickerPackSession,
} from "../handlers/stickerPackSessions.js";
import {
  BotConfig,
  getCurrentConfig,
  log,
} from "../../infrastructure/config/config.js";
import { getMongoClient } from "../../infrastructure/config/mongo.js";
import { UserPreferenceService } from "../../domain/services/UserPreferenceService.js";
import { VIPService } from "../../domain/services/VIPService.js";
import type { SessionService } from "../../domain/services/SessionService.js";
import type { WebSocketInfo } from "../../shared/types/types.js";
import { sendReplyButtons } from "../../shared/utils/interactiveHelper.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";

const DEFAULT_EXTRACT_LIMIT = 5;
const MAX_EXTRACT_PER_CALL = 10;

export function parseExtractRange(
  raw: string | undefined,
  total: number,
): number[] | null {
  if (!raw || !raw.trim()) {
    const count = Math.min(DEFAULT_EXTRACT_LIMIT, total);
    return Array.from({ length: count }, (_, i) => i + 1);
  }

  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    if (n < 1 || n > total) return null;
    return [n];
  }

  const match = trimmed.match(/^(\d+)-(\d+)$/);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  if (start < 1 || end < start || start > total) return null;
  const clampedEnd = Math.min(end, total, start + MAX_EXTRACT_PER_CALL - 1);
  const out: number[] = [];
  for (let i = start; i <= clampedEnd; i++) out.push(i);
  return out;
}

function parseFlagValue(
  input: string,
  flag: string,
): { value?: string; rest: string } {
  const regex = new RegExp(`--${flag}\\s+(?:"([^"]+)"|'([^']+)'|(\\S+))`, "i");
  const match = input.match(regex);
  if (!match) return { rest: input };
  const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
  return {
    value: value || undefined,
    rest: input.replace(match[0], "").trim(),
  };
}

function sanitizeLabel(text: string, maxLen = 64): string {
  return text.replace(/[\r\n]+/g, " ").trim().slice(0, maxLen);
}

export class StickerPackCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "stickerpack",
    aliases: ["spack", "stikerpack"],
    description:
      "Buat, bongkar, dan repack WhatsApp Sticker Pack native (termasuk pack bersuara).",
    helpText: `*Cara pakai:* 📦
• *${BotConfig.prefix}stickerpack create [nama pack]* [--author <nama>] [--desc <teks>] [--crop] — Mulai sesi membuat pack
• Kirim stiker/gambar/video langsung ke chat selama sesi aktif (tambahkan caption \`--audio\` untuk video bersuara)
• Reply media dengan *${BotConfig.prefix}stickerpack add* [--audio] [emoji]
• Reply/kirim gambar dengan *${BotConfig.prefix}stickerpack cover* — Atur ikon tray pack
• *${BotConfig.prefix}stickerpack status* — Lihat isi & ukuran pack
• *${BotConfig.prefix}stickerpack done [nama pack]* — Kirim sebagai Sticker Pack native WhatsApp
• *${BotConfig.prefix}stickerpack cancel* — Batalkan sesi

*Bongkar / Repack:*
• Reply sticker pack dengan *${BotConfig.prefix}stickerpack extract* [nomor|awal-akhir] [--png]
• Reply sticker pack dengan *${BotConfig.prefix}stickerpack repack <nama baru>* [--author <nama>]

*Batasan:*
• 1–${MAX_PACK_STICKERS} stiker per pack, maks. 30 MB total
• Audio per stiker pack maks. 256 KB & 10 detik
• Ekstrak maks. ${MAX_EXTRACT_PER_CALL} stiker sekali panggil
• Custom author tersedia untuk member VIP 👑`,
    category: "utility",
    commandClass: StickerPackCommand,
    cooldown: 5000,
    maxUses: 3,
    vipBypassCooldown: true,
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
    const config = await getCurrentConfig();
    const sub = (args[0] ?? "").toLowerCase();

    if (!sub || sub === "help" || sub === "bantuan") {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} ${StickerPackCommand.commandInfo.helpText}`,
      });
      return;
    }

    try {
      switch (sub) {
        case "create":
        case "start":
        case "mulai":
          await this.handleCreate(args.slice(1), jid, user, sock, msg, config);
          return;
        case "add":
        case "tambah":
          await this.handleAdd(args.slice(1), jid, user, sock, msg, config);
          return;
        case "cover":
        case "icon":
          await this.handleCover(jid, user, sock, msg, config);
          return;
        case "status":
          await this.handleStatus(jid, user, sock, msg, config);
          return;
        case "cancel":
        case "batal":
          await this.handleCancel(jid, user, sock, msg, config);
          return;
        case "done":
        case "send":
        case "selesai":
        case "kirim":
          await this.handleDone(args.slice(1), jid, user, sock, msg, config);
          return;
        case "extract":
        case "bongkar":
          await this.handleExtract(args.slice(1), jid, sock, msg, config);
          return;
        case "repack":
          await this.handleRepack(args.slice(1), jid, user, sock, msg, config);
          return;
        default:
          await sock.sendMessage(jid, {
            text: `${config.emoji.error} Subcommand tidak dikenal: *${sub}*.\nGunakan *${config.prefix}stickerpack help* untuk panduan.`,
          });
      }
    } catch (error) {
      log.error("Error in StickerPackCommand:", error);
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Terjadi kesalahan saat memproses sticker pack: ${error instanceof Error ? error.message : "unknown error"}`,
      });
    }
  }

  private async resolvePublisher(
    user: string,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
    explicitAuthor?: string,
  ): Promise<{ publisher: string; deniedVip: boolean }> {
    const vipService = await VIPService.getInstance();
    const isVip = await vipService.isVIP(user);
    if (explicitAuthor && !isVip) {
      return { publisher: "", deniedVip: true };
    }

    let publisher = msg.pushName?.trim() || config.name || "Nexa AI";
    if (isVip) {
      if (explicitAuthor) {
        publisher = sanitizeLabel(explicitAuthor);
      } else {
        const mongo = await getMongoClient();
        const prefService = new UserPreferenceService(mongo);
        const prefs = await prefService.get(user);
        if (prefs?.stickerAuthor?.trim()) {
          publisher = sanitizeLabel(prefs.stickerAuthor);
        }
      }
    }
    return { publisher, deniedVip: false };
  }

  private async handleCreate(
    subArgs: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const existing = getStickerPackSession(jid, user, msg);
    if (existing) {
      await sendReplyButtons(sock, jid, {
        body: `${config.emoji.info} Kamu masih punya sesi sticker pack aktif: *${existing.packName}* (${existing.items.length}/${MAX_PACK_STICKERS} stiker).\nKirim stiker/gambar/video untuk menambah, atau selesaikan/batalkan sesi ini.`,
        buttons: [
          { id: "cmd:stickerpack done", text: "✅ Kirim Pack" },
          { id: "cmd:stickerpack status", text: "📊 Status" },
          { id: "cmd:stickerpack cancel", text: "🗑️ Batal" },
        ],
      });
      return;
    }

    let raw = subArgs.join(" ").trim();
    const useCrop = /\B--crop\b/i.test(raw);
    raw = raw.replace(/\B--crop\b/gi, "").trim();

    const authorParsed = parseFlagValue(raw, "author");
    raw = authorParsed.rest;
    const descParsed = parseFlagValue(raw, "desc");
    raw = descParsed.rest;

    const { publisher, deniedVip } = await this.resolvePublisher(
      user,
      msg,
      config,
      authorParsed.value,
    );
    if (deniedVip) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Custom author sticker pack hanya untuk member VIP 👑`,
      });
      return;
    }

    const packName = sanitizeLabel(raw || `${config.name} Pack`);
    createStickerPackSession({
      jid,
      userIds: getEffectiveUserIds(user, msg),
      packName,
      publisher,
      description: descParsed.value ? sanitizeLabel(descParsed.value, 200) : undefined,
      useCrop,
    });

    const body =
      `📦 *Sesi Sticker Pack Dimulai!*\n\n` +
      `*Nama Pack:* ${packName}\n` +
      `*Author:* ${publisher}\n` +
      `*Mode Crop:* ${useCrop ? "Ya" : "Auto-fit"}\n\n` +
      `Kirim *stiker, gambar, atau video* langsung ke chat ini (maks. ${MAX_PACK_STICKERS} item, sesi berlaku 10 menit).\n` +
      `• Tambahkan caption \`--audio\` pada video untuk stiker bersuara 🔊\n` +
      `• Reply gambar dengan *${config.prefix}stickerpack cover* untuk ikon tray kustom.`;

    await sendReplyButtons(sock, jid, {
      body,
      footer: "Ketik atau tap tombol di bawah",
      buttons: [
        { id: "cmd:stickerpack done", text: "✅ Kirim Pack" },
        { id: "cmd:stickerpack status", text: "📊 Status" },
        { id: "cmd:stickerpack cancel", text: "🗑️ Batal" },
      ],
    });
  }

  private async handleAdd(
    subArgs: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const session = getStickerPackSession(jid, user, msg);
    if (!session) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Belum ada sesi sticker pack aktif.\nMulai dulu dengan *${config.prefix}stickerpack create <nama pack>*`,
      });
      return;
    }

    const raw = subArgs.join(" ");
    const includeAudio = /\B--audio\b/i.test(raw);
    const useCrop = /\B--crop\b/i.test(raw) ? true : undefined;
    const emojis = extractEmojis(raw);

    const result = await addMediaToStickerPack(sock, jid, session, msg, {
      includeAudio,
      useCrop,
      emojis,
    });

    if (!result.ok) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} ${result.message}`,
      });
      return;
    }

    const soundCount = session.items.filter((i) => Boolean(i.sound)).length;
    const totalMb = (session.totalBytes / (1024 * 1024)).toFixed(2);
    await sendReplyButtons(sock, jid, {
      body:
        `${config.emoji.success} ${result.message}\n` +
        `📦 *${session.packName}* • ${session.items.length}/${MAX_PACK_STICKERS} (${soundCount} bersuara) • ${totalMb} MB`,
      buttons: [
        { id: "cmd:stickerpack done", text: "✅ Kirim Pack" },
        { id: "cmd:stickerpack status", text: "📊 Status" },
        { id: "cmd:stickerpack cancel", text: "🗑️ Batal" },
      ],
    });
  }

  private async handleCover(
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const session = getStickerPackSession(jid, user, msg);
    if (!session) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Belum ada sesi sticker pack aktif.\nMulai dulu dengan *${config.prefix}stickerpack create <nama pack>*`,
      });
      return;
    }

    const direct = normalizeMessageContent(msg.message);
    const ctx =
      direct?.extendedTextMessage?.contextInfo ??
      direct?.imageMessage?.contextInfo;
    const quoted = normalizeMessageContent(ctx?.quotedMessage);

    let target: proto.IWebMessageInfo | null = null;
    if (direct?.imageMessage || direct?.stickerMessage) {
      target = msg;
    } else if (quoted?.imageMessage || quoted?.stickerMessage) {
      target = {
        key: {
          remoteJid: jid,
          fromMe: !ctx?.participant,
          id: ctx?.stanzaId || "",
          participant: ctx?.participant || undefined,
        },
        message: quoted,
      };
    }

    if (!target) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Kirim atau reply gambar/stiker untuk dijadikan cover tray pack.`,
      });
      return;
    }

    const downloaded = await downloadMediaMessage(
      target as WAMessage,
      "buffer",
      {},
      {
        logger: log as unknown as Logger,
        reuploadRequest: sock.updateMediaMessage,
      },
    );
    if (!downloaded || !Buffer.isBuffer(downloaded)) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Gagal mengunduh gambar cover.`,
      });
      return;
    }

    session.cover = await buildCoverPngFromBuffer(downloaded);
    touchStickerPackSession(session);
    await sock.sendMessage(jid, {
      text: `${config.emoji.success} Cover tray untuk pack *${session.packName}* berhasil disimpan!`,
    });
  }

  private async handleStatus(
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const session = getStickerPackSession(jid, user, msg);
    if (!session) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} Tidak ada sesi sticker pack aktif.\nMulai dengan *${config.prefix}stickerpack create <nama pack>*`,
      });
      return;
    }

    const soundCount = session.items.filter((i) => Boolean(i.sound)).length;
    const animCount = session.items.filter((i) => i.isAnimated).length;
    const totalMb = (session.totalBytes / (1024 * 1024)).toFixed(2);
    const body =
      `📊 *Status Sticker Pack*\n\n` +
      `• *Nama:* ${session.packName}\n` +
      `• *Author:* ${session.publisher}\n` +
      `• *Stiker:* ${session.items.length}/${MAX_PACK_STICKERS} (${animCount} animasi, ${soundCount} bersuara)\n` +
      `• *Ukuran:* ${totalMb} MB / 30 MB\n` +
      `• *Cover kustom:* ${session.cover ? "Ya" : "Otomatis dari stiker #1"}`;

    await sendReplyButtons(sock, jid, {
      body,
      buttons: [
        { id: "cmd:stickerpack done", text: "✅ Kirim Pack" },
        { id: "cmd:stickerpack cancel", text: "🗑️ Batal" },
      ],
    });
  }

  private async handleCancel(
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const removed = clearStickerPackSession(jid, user, msg);
    await sock.sendMessage(jid, {
      text: removed
        ? `${config.emoji.success} Sesi sticker pack dibatalkan.`
        : `${config.emoji.info} Tidak ada sesi sticker pack aktif yang bisa dibatalkan.`,
    });
  }

  private async handleDone(
    subArgs: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const session = getStickerPackSession(jid, user, msg);
    if (!session) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Tidak ada sesi sticker pack aktif.\nMulai dengan *${config.prefix}stickerpack create <nama pack>*`,
      });
      return;
    }

    if (session.items.length === 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Pack masih kosong! Kirim minimal 1 stiker/gambar/video dulu sebelum *done*.`,
      });
      return;
    }

    const overrideName = subArgs.join(" ").trim();
    if (overrideName) {
      session.packName = sanitizeLabel(overrideName);
    }

    await sock.sendMessage(jid, {
      text: `${config.emoji.info} Mengemas *${session.packName}* (${session.items.length} stiker)…`,
    });

    const coverPng =
      session.cover ?? (await buildCoverPngFromBuffer(session.items[0].data));
    const payload = buildStickerPackMessageContent(session, coverPng);
    await sock.sendMessage(jid, payload);

    clearStickerPackSession(jid, user, msg);
    log.info(
      `Sticker pack "${session.packName}" (${session.items.length} items) sent for ${user} in ${jid}`,
    );
  }

  private async readQuotedPack(
    jid: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ) {
    const direct = normalizeMessageContent(msg.message);
    const ctx = direct?.extendedTextMessage?.contextInfo;
    const quoted = normalizeMessageContent(ctx?.quotedMessage);
    const packMessage = quoted?.stickerPackMessage;
    if (!packMessage) {
      return { error: "Reply sebuah *Sticker Pack* WhatsApp untuk menggunakan perintah ini." as const };
    }

    const target: proto.IWebMessageInfo = {
      key: {
        remoteJid: jid,
        fromMe: !ctx?.participant,
        id: ctx?.stanzaId || "",
        participant: ctx?.participant || undefined,
      },
      message: { stickerPackMessage: packMessage },
    };

    const archive = await downloadMediaMessage(
      target as WAMessage,
      "buffer",
      {},
      {
        logger: log as unknown as Logger,
        reuploadRequest: sock.updateMediaMessage,
      },
    );
    if (!archive || !Buffer.isBuffer(archive)) {
      return { error: "Gagal mengunduh arsip Sticker Pack dari WhatsApp." as const };
    }

    const pack = await readStickerPack(archive, packMessage);
    return { pack };
  }

  private async handleExtract(
    subArgs: string[],
    jid: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const asPng = subArgs.some((a) => a.toLowerCase() === "--png");
    const rangeArg = subArgs.find((a) => !a.startsWith("--"));

    const loaded = await this.readQuotedPack(jid, sock, msg);
    if ("error" in loaded) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} ${loaded.error}`,
      });
      return;
    }

    const { pack } = loaded;
    const indices = parseExtractRange(rangeArg, pack.stickers.length);
    if (!indices) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Range tidak valid. Pack memiliki *${pack.stickers.length}* stiker. Contoh: *${config.prefix}stickerpack extract 1-5*`,
      });
      return;
    }

    await sock.sendMessage(jid, {
      text:
        `📦 *${pack.name}* oleh _${pack.publisher}_\n` +
        `Total: ${pack.stickers.length} stiker • Mengekstrak ${indices.length} item (${indices[0]}–${indices[indices.length - 1]})${asPng ? " sebagai PNG" : ""}…`,
    });

    let skippedLottie = 0;
    for (const oneBased of indices) {
      const sticker = pack.stickers[oneBased - 1];
      if (!sticker) continue;
      if (sticker.isLottie) {
        skippedLottie++;
        continue;
      }

      if (asPng) {
        const png = await sharp(sticker.data, { pages: 1 }).png().toBuffer();
        await sock.sendMessage(jid, {
          image: png,
          caption: `#${oneBased} • ${pack.name}`,
        });
      } else {
        await sock.sendMessage(jid, {
          sticker: sticker.data,
          isAnimated: sticker.isAnimated,
        });
      }
    }

    if (skippedLottie > 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} ${skippedLottie} stiker berformat Lottie dilewati karena tidak kompatibel untuk dikirim ulang sebagai WebP/PNG.`,
      });
    }
  }

  private async handleRepack(
    subArgs: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    let raw = subArgs.join(" ").trim();
    const authorParsed = parseFlagValue(raw, "author");
    raw = authorParsed.rest;

    const newName = sanitizeLabel(raw);
    if (!newName) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Tulis nama pack baru! Contoh: *${config.prefix}stickerpack repack Pack Favoritku*`,
      });
      return;
    }

    const { publisher, deniedVip } = await this.resolvePublisher(
      user,
      msg,
      config,
      authorParsed.value,
    );
    if (deniedVip) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Custom author sticker pack hanya untuk member VIP 👑`,
      });
      return;
    }

    const loaded = await this.readQuotedPack(jid, sock, msg);
    if ("error" in loaded) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} ${loaded.error}`,
      });
      return;
    }

    const { pack } = loaded;
    const reusable = pack.stickers.filter((s) => !s.isLottie);
    if (reusable.length === 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Pack ini hanya berisi stiker Lottie yang tidak dapat di-repack.`,
      });
      return;
    }

    const coverPng = pack.cover
      ? await buildCoverPngFromBuffer(pack.cover)
      : await buildCoverPngFromBuffer(reusable[0].data);

    await sock.sendMessage(jid, {
      stickerPack: {
        name: newName,
        publisher,
        ...(pack.description ? { description: pack.description } : {}),
        cover: coverPng,
        stickers: reusable.slice(0, MAX_PACK_STICKERS).map((item) => ({
          data: item.data,
          emojis: item.emojis.slice(0, 3),
          ...(item.accessibilityLabel
            ? { accessibilityLabel: item.accessibilityLabel }
            : {}),
        })),
      },
    });
  }
}
