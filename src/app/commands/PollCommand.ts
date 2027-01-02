import {
  normalizeMessageContent,
  validatePoll,
  type proto,
  type WAMessageKey,
} from "baileys";
import NodeCache from "node-cache";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import {
  BotConfig,
  getCurrentConfig,
  log,
} from "../../infrastructure/config/config.js";
import type { SessionService } from "../../domain/services/SessionService.js";
import { TixService } from "../../domain/services/TixService.js";
import { RpgRunService } from "../../domain/services/rpg/RpgRunService.js";
import { buildChoices } from "../../domain/services/rpg/RpgPresenter.js";
import type { WebSocketInfo } from "../../shared/types/types.js";

export const MAX_POLL_OPTIONS = 12;
export const MIN_POLL_OPTIONS = 2;
export const MAX_POLL_NAME_LENGTH = 255;
export const MAX_POLL_OPTION_LENGTH = 100;
const LATEST_POLL_TTL_SECONDS = 24 * 60 * 60;

const latestChatPolls = new NodeCache({
  stdTTL: LATEST_POLL_TTL_SECONDS,
  checkperiod: 300,
  useClones: false,
});

export function rememberLatestPollKey(jid: string, key: WAMessageKey): void {
  if (!key?.id) return;
  latestChatPolls.set(jid, key);
}

export function getLatestPollKey(jid: string): WAMessageKey | undefined {
  return latestChatPolls.get<WAMessageKey>(jid);
}

export function clearPollCacheForTests(): void {
  latestChatPolls.flushAll();
}

export interface ParsedPollInput {
  question: string;
  options: string[];
  selectableCount: number;
}

export function parsePollInput(raw: string): {
  parsed?: ParsedPollInput;
  error?: string;
} {
  let body = raw.trim();
  let selectableCount = 0; // 0 = multi-select

  if (/^--single\b/i.test(body)) {
    selectableCount = 1;
    body = body.replace(/^--single\b\s*/i, "");
  } else if (/^--multi\b/i.test(body)) {
    selectableCount = 0;
    body = body.replace(/^--multi\b\s*/i, "");
  }

  const segments = body
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length < 3) {
    return {
      error:
        "Format: `!poll [--single|--multi] Pertanyaan | Opsi 1 | Opsi 2 [| Opsi 3...]` (minimal 2 opsi).",
    };
  }

  const question = segments[0].slice(0, MAX_POLL_NAME_LENGTH);
  const seen = new Set<string>();
  const options: string[] = [];

  for (const rawOpt of segments.slice(1)) {
    const opt = rawOpt.slice(0, MAX_POLL_OPTION_LENGTH).trim();
    if (!opt) continue;
    const key = opt.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(opt);
    if (options.length >= MAX_POLL_OPTIONS) break;
  }

  if (options.length < MIN_POLL_OPTIONS) {
    return {
      error: `Minimal diperlukan ${MIN_POLL_OPTIONS} opsi unik untuk membuat poll.`,
    };
  }

  return { parsed: { question, options, selectableCount } };
}

function hasPollCreation(message: proto.IMessage | null | undefined): boolean {
  if (!message) return false;
  const extra = message as Record<string, unknown>;
  return Boolean(
    message.pollCreationMessage ||
      message.pollCreationMessageV2 ||
      message.pollCreationMessageV3 ||
      extra.pollCreationMessageV4 ||
      extra.pollCreationMessageV5 ||
      extra.pollCreationMessageV6,
  );
}

export function resolveTargetPollKey(
  jid: string,
  msg: proto.IWebMessageInfo,
): WAMessageKey | null {
  const inner = normalizeMessageContent(msg.message);
  const ctx = inner?.extendedTextMessage?.contextInfo;
  const quoted = normalizeMessageContent(ctx?.quotedMessage);

  if (quoted && hasPollCreation(quoted) && ctx?.stanzaId) {
    return {
      remoteJid: jid,
      id: ctx.stanzaId,
      fromMe: !ctx.participant,
      participant: ctx.participant || undefined,
    };
  }

  return getLatestPollKey(jid) ?? null;
}

export class PollCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "poll",
    aliases: ["voting", "polling"],
    description:
      "Buat polling dinamis (bisa tambah opsi), voting film TIX, atau voting aksi party RPG.",
    helpText: `*Cara pakai:* 📊
• *${BotConfig.prefix}poll <pertanyaan> | <opsi 1> | <opsi 2>* — Poll multi-pilihan (member bisa tambah opsi)
• *${BotConfig.prefix}poll --single <pertanyaan> | <opsi 1> | <opsi 2>* — Poll satu pilihan
• *${BotConfig.prefix}poll add <opsi baru>* — Tambah opsi ke poll terakhir di chat ini (atau reply poll mana pun)
• *${BotConfig.prefix}poll tix [@kota]* — Buat polling nonton film sedang tayang dari TIX
• *${BotConfig.prefix}poll rpg* — Buat polling native untuk pilihan aksi party RPG aktif

*Batasan:*
• 2–${MAX_POLL_OPTIONS} opsi unik (maks. ${MAX_POLL_OPTION_LENGTH} karakter per opsi)`,
    category: "utility",
    commandClass: PollCommand,
    cooldown: 5000,
    maxUses: 5,
  };

  private tixService = new TixService();
  private rpgRuns = new RpgRunService();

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
    const config = await getCurrentConfig();
    const raw = args.join(" ").trim();
    const sub = (args[0] ?? "").toLowerCase();

    if (!raw || sub === "help" || sub === "bantuan") {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} ${PollCommand.commandInfo.helpText}`,
      });
      return;
    }

    try {
      if (sub === "add" || sub === "tambah") {
        await this.handleAddOption(args.slice(1), jid, sock, msg, config);
        return;
      }

      if (sub === "tix" || sub === "film") {
        await this.handleTixPoll(args.slice(1), jid, sock, config);
        return;
      }

      if (sub === "rpg") {
        await this.handleRpgPoll(jid, sock, config);
        return;
      }

      const { parsed, error } = parsePollInput(raw);
      if (!parsed) {
        await sock.sendMessage(jid, {
          text: `${config.emoji.error} ${error}`,
        });
        return;
      }

      await this.sendDynamicPoll(sock, jid, parsed, config);
    } catch (error) {
      log.error("Error in PollCommand:", error);
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Gagal memproses poll: ${error instanceof Error ? error.message : "unknown error"}`,
      });
    }
  }

  private async sendDynamicPoll(
    sock: WebSocketInfo,
    jid: string,
    input: ParsedPollInput,
    config: typeof BotConfig,
  ): Promise<void> {
    const pollPayload = {
      name: input.question,
      values: input.options,
      selectableCount: input.selectableCount,
      allowAddOption: true,
    };

    const problems = validatePoll(pollPayload);
    if (problems.length > 0) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Poll tidak valid: ${problems.map((p) => `${p.field}: ${p.problem}`).join("; ")}`,
      });
      return;
    }

    const sent = await sock.sendMessage(jid, { poll: pollPayload });
    if (sent?.key) {
      rememberLatestPollKey(jid, sent.key);
    }
  }

  private async handleAddOption(
    subArgs: string[],
    jid: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const optionName = subArgs
      .join(" ")
      .trim()
      .slice(0, MAX_POLL_OPTION_LENGTH);
    if (!optionName) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Tulis nama opsi baru! Contoh: *${config.prefix}poll add Ramen*`,
      });
      return;
    }

    const targetKey = resolveTargetPollKey(jid, msg);
    if (!targetKey) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Tidak ditemukan poll target. Reply sebuah pesan poll atau buat poll dulu dengan *${config.prefix}poll*!`,
      });
      return;
    }

    try {
      await sock.sendMessage(jid, {
        addPollOption: {
          key: targetKey,
          optionName,
        },
      });
      await sock.sendMessage(jid, {
        text: `${config.emoji.success} Opsi *"${optionName}"* berhasil ditambahkan ke poll!`,
      });
    } catch (error) {
      log.warn("addPollOption failed:", error);
      await sock.sendMessage(jid, {
        text:
          `${config.emoji.error} Gagal menambahkan opsi ke poll. ` +
          `Pastikan poll mengizinkan penambahan opsi, opsi belum ada, dan pesan poll masih tersimpan (${error instanceof Error ? error.message : "error"}).`,
      });
    }
  }

  private async handleTixPoll(
    subArgs: string[],
    jid: string,
    sock: WebSocketInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    const cityQuery = subArgs
      .join(" ")
      .replace(/^@/, "")
      .trim() || undefined;
    const resolution = await this.tixService.resolveCity(cityQuery);
    if (resolution.status !== "resolved") {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Kota *${cityQuery || "default"}* tidak ditemukan atau ambigu.`,
      });
      return;
    }

    const listing = await this.tixService.getMovies(
      resolution.city,
      "now_playing",
    );
    const titles = Array.from(
      new Set(
        listing.nowPlaying
          .map((m) => m.title.trim().slice(0, MAX_POLL_OPTION_LENGTH))
          .filter(Boolean),
      ),
    ).slice(0, 10);

    if (titles.length < MIN_POLL_OPTIONS) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} Film yang sedang tayang di *${resolution.city.name}* kurang dari 2 judul untuk dibuat polling.`,
      });
      return;
    }

    await this.sendDynamicPoll(
      sock,
      jid,
      {
        question: `🎬 Nonton film apa di ${resolution.city.name}?`,
        options: titles,
        selectableCount: 0,
      },
      config,
    );
  }

  private async handleRpgPoll(
    jid: string,
    sock: WebSocketInfo,
    config: typeof BotConfig,
  ): Promise<void> {
    if (!jid.endsWith("@g.us")) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Polling party RPG hanya bisa digunakan di grup.`,
      });
      return;
    }

    const run = await this.rpgRuns.findActiveParty(jid);
    if (!run || run.status !== "active") {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} Tidak ada party RPG aktif di grup ini.`,
      });
      return;
    }

    const choices = buildChoices(run);
    if (choices.length < MIN_POLL_OPTIONS) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.info} Pilihan aksi saat ini kurang dari 2 untuk dibuat polling.`,
      });
      return;
    }

    const options = choices
      .slice(0, MAX_POLL_OPTIONS)
      .map((choice, idx) =>
        `${idx + 1}. ${choice.label}`.slice(0, MAX_POLL_OPTION_LENGTH),
      );

    await this.sendDynamicPoll(
      sock,
      jid,
      {
        question: `⚔️ RPG Turn ${run.turn}: Langkah party berikutnya?`,
        options,
        selectableCount: 1,
      },
      config,
    );
  }
}
