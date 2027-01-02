import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import {
  BotConfig,
  getCurrentConfig,
  log,
} from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { ReminderService } from "../../domain/services/ReminderService.js";
import { getMongoClient } from "../../infrastructure/config/mongo.js";
import { generateText, Output } from "ai";
import { z } from "zod";
import {
  formatIndonesianDate,
  parseIndonesianDate,
} from "../../shared/utils/indonesianDateParser.js";
import { AIProviderRouterService } from "../../domain/services/AIProviderRouterService.js";
import {
  cancelNativeMessage,
  scheduleNativeMessage,
} from "../../domain/services/ScheduledMessageService.js";
import { sendInteractiveForm } from "../../shared/utils/interactiveHelper.js";
import { registerPendingForm } from "../handlers/interactiveRouter.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";

const aiReminderExtractionSchema = z.object({
  status: z.enum(["ok", "invalid"]),
  message: z.string().optional(),
  scheduledTimeIso: z.string().optional(),
  reason: z.string().optional(),
});

type AIReminderParseResult =
  | {
      status: "ok";
      parsedDate: Date;
      message: string;
    }
  | {
      status: "invalid";
      reason?: string;
    };

type LegacyReminderParseResult =
  | {
      status: "ok";
      parsedDate: Date;
      message: string;
    }
  | {
      status: "invalid";
      userMessage?: string;
    };

export class RemindCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "remind",
    aliases: ["reminder", "ingetin"],
    description: "Buat pengingat dengan bahasa natural Indonesia.",
    helpText: `*Cara pakai:* ⏰
• *${BotConfig.prefix}remind <waktu> <pesan>* — Buat pengingat
• *${BotConfig.prefix}remind --native <waktu> <pesan>* — Jadwalkan langsung via WhatsApp Native Scheduled Message
• *${BotConfig.prefix}remind form* — Buat pengingat lewat form interaktif
• Bisa pakai pemisah antara waktu dan pesan: '|'' atau '-'
  Contoh: *${BotConfig.prefix}remind 2 jam lagi | tidur*  atau  *${BotConfig.prefix}remind besok pagi - meeting penting*
• *${BotConfig.prefix}remind list* — Lihat semua pengingat
• *${BotConfig.prefix}remind delete <nomor>* — Hapus pengingat
• *${BotConfig.prefix}remind clear* — Hapus semua pengingat

*Contoh waktu:*
• "besok pagi" — Besok jam 8 pagi
• "2 jam lagi" — 2 jam dari sekarang
• "jumat jam 9 pagi" — Jumat depan jam 9
• "minggu depan" — Minggu depan jam 9 pagi
• "lusa sore" — Lusa jam 4 sore
• "30 menit lagi" — 30 menit dari sekarang

*Contoh lengkap:*
• *${BotConfig.prefix}remind besok pagi meeting penting*
• *${BotConfig.prefix}remind 2 jam lagi cek oven*
• *${BotConfig.prefix}remind jumat sore jangan lupa bayar tagihan*
• *${BotConfig.prefix}remind 45 menit lagi | angkat cucian*
• *${BotConfig.prefix}remind besok malam - kirim laporan mingguan*

*Info:*
• Timezone: WIB (UTC+7)
• Reminder akan dihapus otomatis setelah 7 hari
• Maksimal 20 reminder aktif per user`,
    category: "utility",
    commandClass: RemindCommand,
    cooldown: 10000,
    maxUses: 5,
  };

  private readonly MAX_REMINDERS_PER_USER = 20;
  private providerRouter = AIProviderRouterService.getInstance();

  async handleCommand(
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    sessionService: SessionService,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    const config = await getCurrentConfig();

    try {
      const mongoClient = await getMongoClient();
      const reminderService = await ReminderService.getInstance(mongoClient);

      // Handle subcommands
      if (args.length === 0) {
        await sock.sendMessage(jid, {
          text: `${config.emoji.info} ${RemindCommand.commandInfo.helpText}`,
        });
        return;
      }

      const subcommand = args[0].toLowerCase();

      // Interactive form
      if (subcommand === "form" || subcommand === "setup") {
        await this.handleForm(jid, user, sock, msg, config);
        return;
      }

      // List reminders
      if (subcommand === "list" || subcommand === "daftar") {
        await this.handleList(reminderService, user, jid, sock, config);
        return;
      }

      // Delete reminder
      if (subcommand === "delete" || subcommand === "hapus") {
        await this.handleDelete(reminderService, user, jid, sock, config, args);
        return;
      }

      // Clear all reminders
      if (subcommand === "clear" || subcommand === "bersihkan") {
        await this.handleClear(reminderService, user, jid, sock, config);
        return;
      }

      // Create new reminder (supports optional --native flag)
      const useNative = args.some((a) => a.toLowerCase() === "--native");
      const filteredArgs = args.filter((a) => a.toLowerCase() !== "--native");
      await this.handleCreate(
        reminderService,
        user,
        jid,
        sock,
        config,
        filteredArgs,
        useNative,
      );
    } catch (error) {
      log.error("Error in RemindCommand:", error);
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Yah ada error nih 😢\n\nCoba lagi ya bestie!`,
      });
    }
  }

  /**
   * Handle creating a new reminder
   */
  private async handleCreate(
    reminderService: ReminderService,
    user: string,
    jid: string,
    sock: WebSocketInfo,
    config: typeof BotConfig,
    args: string[],
    useNative = false,
  ): Promise<void> {
    // Check user's reminder count
    const count = await reminderService.countUserReminders(user);
    if (count >= this.MAX_REMINDERS_PER_USER) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Waduh, kamu udah punya ${count} reminder aktif!\n\nMaksimal ${this.MAX_REMINDERS_PER_USER} reminder per user ya. Hapus yang lama dulu dengan *${config.prefix}remind delete <nomor>*`,
      });
      return;
    }

    // Parse input with AI first for better natural-language accuracy.
    // Fall back to legacy parser if AI is unavailable or returns invalid output.
    const rawInput = args.join(" ").trim();
    let parsedDate: Date | null = null;
    let message = "";
    const aiParsed = await this.parseReminderInputWithAI(rawInput);

    if (aiParsed.status === "ok") {
      parsedDate = aiParsed.parsedDate;
      message = aiParsed.message;
    } else {
      log.warn(
        `[RemindCommand] AI parser fallback triggered: ${aiParsed.reason || "unknown reason"}`,
      );

      const legacyParsed = this.parseReminderInputLegacy(args, config);
      if (legacyParsed.status === "ok") {
        parsedDate = legacyParsed.parsedDate;
        message = legacyParsed.message;
      } else if (legacyParsed.userMessage) {
        await sock.sendMessage(jid, {
          text: legacyParsed.userMessage,
        });
        return;
      }
    }

    if (!parsedDate) {
      const aiDetail =
        aiParsed.status === "invalid" && aiParsed.reason
          ? `\n\nDetail AI parser: ${aiParsed.reason}`
          : "";

      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Hmm, gak ngerti waktu yang kamu maksud nih 🤔\n\n*Contoh yang bener:*\n• besok pagi\n• 2 jam lagi\n• jumat sore\n• minggu depan\n• 30 menit lagi\n\nCoba lagi ya!${aiDetail}`,
      });
      return;
    }

    if (!message || message.trim().length === 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Eh, pesan reminder-nya mana? 😅\n\n*Format:*\n*${config.prefix}remind <waktu> <pesan>*\n\n*Contoh:*\n*${config.prefix}remind besok pagi meeting penting*`,
      });
      return;
    }

    // Check if date is in the past (with 1 minute grace period)
    const now = new Date();
    if (parsedDate.getTime() < now.getTime() - 60000) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Eh, waktu yang kamu kasih udah lewat bestie! ⏰\n\nCoba kasih waktu yang lebih kedepan dong.`,
      });
      return;
    }

    // Create reminder (native WhatsApp scheduled message or cron fallback)
    const groupId = jid.endsWith("@g.us") ? jid : undefined;
    const formattedDate = formatIndonesianDate(parsedDate);
    let deliveryMode: "cron" | "native" = "cron";
    let scheduledMessageKey:
      | {
          remoteJid?: string | null;
          id?: string | null;
          fromMe?: boolean | null;
          participant?: string | null;
        }
      | undefined;
    let fallbackNote = "";

    if (useNative) {
      try {
        const nativeText =
          `⏰ *Reminder (Native)!*\n\n📝 ${message.trim()}\n\n` +
          `🕐 Dijadwalkan: ${formattedDate}\n\n@${user.split("@")[0]}`;
        const scheduled = await scheduleNativeMessage(
          sock,
          jid,
          { text: nativeText, mentions: [user] },
          parsedDate,
        );
        deliveryMode = "native";
        scheduledMessageKey = {
          remoteJid: scheduled.key.remoteJid,
          id: scheduled.key.id,
          fromMe: scheduled.key.fromMe,
          participant: scheduled.key.participant,
        };
      } catch (nativeErr) {
        log.warn(
          "[RemindCommand] Native scheduling failed, falling back to cron:",
          nativeErr instanceof Error ? nativeErr.message : String(nativeErr),
        );
        fallbackNote =
          `\n\n_Catatan: penjadwalan native tidak tersedia (${nativeErr instanceof Error ? nativeErr.message : "gagal"}), otomatis disimpan via scheduler cron._`;
      }
    }

    const reminderId = await reminderService.create({
      userId: user,
      groupId,
      message: message.trim(),
      scheduledTime: parsedDate,
      timezone: 7, // WIB
      deliveryMode,
      ...(scheduledMessageKey ? { scheduledMessageKey } : {}),
    });

    const modeBadge =
      deliveryMode === "native" ? "⚡ Native (WhatsApp)" : "🕒 Cron (Bot)";
    await sock.sendMessage(jid, {
      text: `${config.emoji.success} Reminder berhasil dibuat! ✨\n\n📝 *Pesan:* ${message.trim()}\n⏰ *Waktu:* ${formattedDate}\n📡 *Mode:* ${modeBadge}\n🆔 *ID:* #${count + 1}\n\nAku akan ingetin kamu nanti ya! 💭${fallbackNote}`,
    });

    log.info(
      `Reminder created: ${reminderId} (${deliveryMode}) for user ${user} at ${parsedDate}`,
    );
  }

  private async handleForm(
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const sent = await sendInteractiveForm(sock, jid, {
      title: "⏰ Buat Pengingat",
      body: "Atur waktu, mode pengiriman, dan pesan pengingatmu lewat form di bawah:",
      footer: `${config.name} Reminder (WIB)`,
      fallbackText:
        `Gunakan perintah manual:\n` +
        `• *${config.prefix}remind 1 jam lagi | cek oven*\n` +
        `• *${config.prefix}remind --native besok pagi | meeting*`,
      form: {
        button: "Isi Form Reminder",
        steps: [
          {
            type: "choice",
            id: "time_preset",
            label: "Kapan harus diingatkan?",
            default: "1 jam lagi",
            options: [
              { id: "15 menit lagi", title: "15 menit lagi" },
              { id: "1 jam lagi", title: "1 jam lagi" },
              { id: "3 jam lagi", title: "3 jam lagi" },
              { id: "besok pagi", title: "Besok pagi (08:00)" },
              { id: "custom", title: "Tulis waktu sendiri" },
            ],
          },
          {
            type: "pills",
            id: "delivery",
            label: "Mode pengiriman",
            default: "cron",
            options: [
              { id: "cron", title: "Cron (Stabil)" },
              { id: "native", title: "Native WA" },
            ],
          },
          {
            type: "text",
            label: "Detail pengingat",
            fields: [
              {
                id: "message",
                label: "Pesan reminder",
                required: true,
              },
              {
                id: "custom_time",
                label: "Waktu kustom (jika pilih 'Tulis waktu sendiri')",
                required: false,
              },
            ],
          },
        ],
      },
    });

    registerPendingForm({
      kind: "remind_create",
      jid,
      userIds: getEffectiveUserIds(user, msg),
      messageId: sent?.key?.id ?? undefined,
      allowAnyGroupMember: jid.endsWith("@g.us"),
    });
  }

  private async parseReminderInputWithAI(
    rawInput: string,
  ): Promise<AIReminderParseResult> {
    try {
      const route = this.providerRouter.getRoutedModel();
      const nowWibIso = this.toWibIso8601(new Date());

      log.debug(
        `[RemindCommand] Parsing with AI provider=${route.provider}, model=${route.modelId}`,
      );

      const result = await generateText({
        model: route.model,
        output: Output.object({
          schema: aiReminderExtractionSchema,
          name: "reminder_extraction",
          description:
            "Ekstraksi waktu reminder dan pesan reminder dari input natural bahasa Indonesia.",
        }),
        instructions:
          "Kamu adalah parser reminder bahasa Indonesia. " +
          "Ekstrak waktu reminder dan pesan reminder dari input user. " +
          "Aturan: " +
          "1) status='ok' hanya jika waktu dan pesan sama-sama jelas. " +
          "2) scheduledTimeIso wajib ISO-8601 lengkap dengan timezone +07:00 (WIB). " +
          "3) Gunakan currentWib sebagai referensi waktu untuk frasa relatif. " +
          "4) Jika ambigu, pilih waktu terdekat di masa depan. " +
          "5) Jika user hanya memberi waktu tanpa pesan, status='invalid'. " +
          "6) reason singkat dalam Bahasa Indonesia jika invalid.",
        prompt:
          `currentWib: ${nowWibIso}\n` +
          `userInput: ${rawInput}\n\n` +
          "Kembalikan hasil sesuai schema.",
        temperature: 0,
        maxOutputTokens: 220,
      });

      const parsedOutput = result.output;

      if (parsedOutput.status !== "ok") {
        return {
          status: "invalid",
          reason: parsedOutput.reason || "Input reminder belum cukup jelas.",
        };
      }

      const message = parsedOutput.message?.trim() || "";
      const scheduledTimeIso = parsedOutput.scheduledTimeIso?.trim() || "";

      if (!message) {
        return {
          status: "invalid",
          reason: "Pesan reminder tidak ditemukan.",
        };
      }

      if (!scheduledTimeIso) {
        return {
          status: "invalid",
          reason: "Waktu reminder tidak ditemukan.",
        };
      }

      const parsedDate = new Date(scheduledTimeIso);
      if (Number.isNaN(parsedDate.getTime())) {
        return {
          status: "invalid",
          reason: `Format waktu dari AI tidak valid: ${scheduledTimeIso}`,
        };
      }

      return {
        status: "ok",
        parsedDate,
        message,
      };
    } catch (error) {
      log.error("AI reminder parser error:", error);
      return {
        status: "invalid",
        reason: "AI parser sedang tidak tersedia.",
      };
    }
  }

  private parseReminderInputLegacy(
    args: string[],
    config: typeof BotConfig,
  ): LegacyReminderParseResult {
    let parsedDate: Date | null = null;
    let message = "";

    // Prefer explicit divider first: '|' or '-' as standalone token.
    const dividerIdx = args.findIndex((t) => t === "|" || t === "-");
    if (dividerIdx !== -1) {
      const timePhrase = args.slice(0, dividerIdx).join(" ").trim();
      message = args
        .slice(dividerIdx + 1)
        .join(" ")
        .trim();

      if (!timePhrase) {
        return {
          status: "invalid",
          userMessage: `${config.emoji.error} Bagian waktu sebelum pemisah kosong nih. Contoh: *${config.prefix}remind 2 jam lagi | tidur*`,
        };
      }

      if (!message) {
        return {
          status: "invalid",
          userMessage: `${config.emoji.error} Pesan setelah pemisah kosong. Contoh: *${config.prefix}remind besok pagi - meeting penting*`,
        };
      }

      const dt = parseIndonesianDate(timePhrase);
      if (!dt) {
        return {
          status: "invalid",
          userMessage: `${config.emoji.error} Gak ngerti format waktunya: "${timePhrase}" 😕\nCoba contoh: *2 jam lagi*, *besok pagi*, *jumat sore*`,
        };
      }

      parsedDate = dt;
    } else {
      // Infer time phrase from left side while preserving at least 1 token for message.
      const maxTimeTokens = Math.min(Math.max(args.length - 1, 1), 6);
      for (let i = maxTimeTokens; i >= 1; i--) {
        const timeTokens = args.slice(0, i).join(" ");
        const candidateMessage = args.slice(i).join(" ").trim();
        const testDate = parseIndonesianDate(timeTokens);

        if (testDate && testDate > new Date() && candidateMessage.length > 0) {
          parsedDate = testDate;
          message = candidateMessage;
          break;
        }
      }
    }

    if (!parsedDate) {
      return {
        status: "invalid",
      };
    }

    return {
      status: "ok",
      parsedDate,
      message: message.trim(),
    };
  }

  private toWibIso8601(date: Date): string {
    const wibDate = new Date(date.getTime() + 7 * 60 * 60 * 1000);
    const year = wibDate.getUTCFullYear();
    const month = String(wibDate.getUTCMonth() + 1).padStart(2, "0");
    const day = String(wibDate.getUTCDate()).padStart(2, "0");
    const hours = String(wibDate.getUTCHours()).padStart(2, "0");
    const minutes = String(wibDate.getUTCMinutes()).padStart(2, "0");
    const seconds = String(wibDate.getUTCSeconds()).padStart(2, "0");

    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}+07:00`;
  }

  /**
   * Handle listing reminders
   */
  private async handleList(
    reminderService: ReminderService,
    user: string,
    jid: string,
    sock: WebSocketInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const reminders = await reminderService.getUserReminders(user, false);

    if (reminders.length === 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} Kamu belum punya reminder aktif nih!\n\nBuat reminder baru dengan:\n*${config.prefix}remind <waktu> <pesan>*`,
      });
      return;
    }

    let text = `⏰ *Reminder Kamu* (${reminders.length}/${this.MAX_REMINDERS_PER_USER})\n\n`;

    reminders.forEach((reminder, index) => {
      const formattedDate = formatIndonesianDate(reminder.scheduledTime);
      const badge = reminder.deliveryMode === "native" ? "⚡ Native" : "🕒 Cron";
      text += `*${index + 1}.* ${reminder.message} _(${badge})_\n`;
      text += `   ⏰ ${formattedDate}\n\n`;
    });

    text += `\nHapus dengan: *${config.prefix}remind delete <nomor>*`;

    await sock.sendMessage(jid, { text });
  }

  /**
   * Handle deleting a reminder
   */
  private async handleDelete(
    reminderService: ReminderService,
    user: string,
    jid: string,
    sock: WebSocketInfo,
    config: typeof BotConfig,
    args: string[],
  ): Promise<void> {
    if (args.length < 2) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Kasih nomor reminder yang mau dihapus dong!\n\n*Format:*\n*${config.prefix}remind delete <nomor>*\n\nLihat daftar reminder dengan: *${config.prefix}remind list*`,
      });
      return;
    }

    const index = parseInt(args[1]) - 1;

    if (isNaN(index) || index < 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Nomor reminder-nya gak valid nih!\n\nPakai nomor dari *${config.prefix}remind list* ya.`,
      });
      return;
    }

    const reminders = await reminderService.getUserReminders(user, false);

    if (index >= reminders.length) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Reminder nomor ${index + 1} gak ada bestie!\n\nKamu cuma punya ${reminders.length} reminder. Cek lagi dengan *${config.prefix}remind list*`,
      });
      return;
    }

    const reminder = reminders[index];
    let nativeNote = "";
    if (reminder.deliveryMode === "native" && reminder.scheduledMessageKey) {
      const cancelRes = await cancelNativeMessage(
        sock,
        reminder.groupId || reminder.userId,
        reminder.scheduledMessageKey,
      );
      nativeNote = cancelRes.cancelled
        ? "\n_Pesan terjadwal native juga telah dibatalkan di WhatsApp._"
        : `\n_Catatan: ${cancelRes.reason}_`;
    }

    const deleted = await reminderService.delete(reminder._id!, user);

    if (deleted) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.success} Reminder berhasil dihapus! 🗑️\n\n❌ "${reminder.message}"${nativeNote}`,
      });
    } else {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Gagal hapus reminder nih 😢\n\nCoba lagi ya!`,
      });
    }
  }

  /**
   * Handle clearing all reminders
   */
  private async handleClear(
    reminderService: ReminderService,
    user: string,
    jid: string,
    sock: WebSocketInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const active = await reminderService.getUserReminders(user, false);
    let nativeUnscheduled = 0;
    let nativeMissed = 0;
    for (const reminder of active) {
      if (reminder.deliveryMode === "native" && reminder.scheduledMessageKey) {
        const res = await cancelNativeMessage(
          sock,
          reminder.groupId || reminder.userId,
          reminder.scheduledMessageKey,
        );
        if (res.cancelled) nativeUnscheduled++;
        else nativeMissed++;
      }
    }

    const count = await reminderService.deleteAllUserReminders(user);

    if (count === 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} Kamu gak punya reminder aktif yang bisa dihapus!`,
      });
      return;
    }

    const extra =
      nativeUnscheduled > 0 || nativeMissed > 0
        ? `\n_Native WA dibatalkan: ${nativeUnscheduled}${nativeMissed > 0 ? `, gagal dibatalkan di server (kemungkinan restart): ${nativeMissed}` : ""}._`
        : "";

    await sock.sendMessage(jid, {
      text: `${config.emoji.success} Semua reminder berhasil dihapus! 🗑️\n\nTotal ${count} reminder dihapus.${extra}`,
    });
  }
}
