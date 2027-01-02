import { randomBytes } from "node:crypto";
import NodeCache from "node-cache";
import type { FormAnswers, proto } from "baileys";
import { getCurrentConfig, log } from "../../infrastructure/config/config.js";
import { clearPendingConfirmations } from "../../infrastructure/mcp/McpToolService.js";
import type { WebSocketInfo } from "../../shared/types/types.js";
import { normalizeInteractiveTap } from "../../shared/utils/interactiveHelper.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";
import type { CommandHandler } from "./CommandHandler.js";

const MCP_TOKEN_TTL_SECONDS = 10 * 60;
const FORM_CONTEXT_TTL_SECONDS = 10 * 60;
const DL_TOKEN_TTL_SECONDS = 10 * 60;
const MAX_CMD_LENGTH = 512;

export type InteractiveFormKind =
  | "rpg_setup"
  | "remind_create"
  | "tix_search"
  | "dl_request"
  | "cekresi_track"
  | "kurs_convert";

interface PendingMcpApproval {
  sessionKey: string;
  jid: string;
  userIds: string[];
  toolNames: string[];
}

interface PendingDownloadChoice {
  jid: string;
  userIds: string[];
  url: string;
}

interface PendingFormContext {
  kind: InteractiveFormKind;
  originJid: string;
  userIds: string[];
  messageId?: string;
  allowAnyGroupMember: boolean;
}

const DUPLICATE_CMD_TAP_MS = 1200;

const mcpApprovals = new NodeCache({
  stdTTL: MCP_TOKEN_TTL_SECONDS,
  checkperiod: 60,
  useClones: false,
});

const pendingDownloadUrls = new NodeCache({
  stdTTL: DL_TOKEN_TTL_SECONDS,
  checkperiod: 60,
  useClones: false,
});

const pendingForms = new NodeCache({
  stdTTL: FORM_CONTEXT_TTL_SECONDS,
  checkperiod: 60,
  useClones: false,
});

const recentCmdTaps = new NodeCache({
  stdTTL: 5,
  checkperiod: 30,
  useClones: false,
});

function normalizeId(id: string): string {
  return id.replace(/:[^@]+@/, "@").toLowerCase();
}

function formCacheKey(jid: string, userId: string): string {
  return `${jid}:${normalizeId(userId)}`;
}

function firstString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return (value[0] ?? "").trim();
  return typeof value === "string" ? value.trim() : "";
}

export function registerMcpConfirmation(input: {
  sessionKey: string;
  jid: string;
  userIds: string[];
  toolNames: string[];
}): string {
  const token = randomBytes(8).toString("hex");
  const normalizedIds = Array.from(
    new Set(input.userIds.map(normalizeId).filter(Boolean)),
  );
  mcpApprovals.set(token, {
    sessionKey: input.sessionKey,
    jid: input.jid,
    userIds: normalizedIds,
    toolNames: input.toolNames,
  } satisfies PendingMcpApproval);
  return token;
}

function formUserKey(userId: string): string {
  return `user:${normalizeId(userId)}`;
}

function formMessageKey(messageId: string): string {
  return `msg:${messageId}`;
}

export function registerPendingForm(input: {
  kind: InteractiveFormKind;
  jid: string;
  userIds: string[];
  messageId?: string;
  allowAnyGroupMember?: boolean;
}): void {
  const normalizedIds = Array.from(
    new Set(input.userIds.map(normalizeId).filter(Boolean)),
  );
  const allowAnyGroupMember =
    input.allowAnyGroupMember ?? input.jid.endsWith("@g.us");
  const entry: PendingFormContext = {
    kind: input.kind,
    originJid: input.jid,
    userIds: normalizedIds,
    messageId: input.messageId,
    allowAnyGroupMember,
  };
  if (input.messageId) {
    pendingForms.set(formMessageKey(input.messageId), entry);
  }
  for (const id of normalizedIds) {
    pendingForms.set(formCacheKey(input.jid, id), entry);
    pendingForms.set(formUserKey(id), entry);
  }
}

export function clearPendingFormsForUser(jid: string, userIds: string[]): void {
  for (const id of userIds) {
    pendingForms.del(formCacheKey(jid, id));
    pendingForms.del(formUserKey(id));
  }
}

export function registerPendingDownloadUrl(input: {
  jid: string;
  userIds: string[];
  url: string;
}): string {
  const token = randomBytes(8).toString("hex");
  const normalizedIds = Array.from(
    new Set(input.userIds.map(normalizeId).filter(Boolean)),
  );
  pendingDownloadUrls.set(token, {
    jid: input.jid,
    userIds: normalizedIds,
    url: input.url.trim(),
  } satisfies PendingDownloadChoice);
  return token;
}

export function clearInteractiveRouterStateForTests(): void {
  mcpApprovals.flushAll();
  pendingDownloadUrls.flushAll();
  pendingForms.flushAll();
  recentCmdTaps.flushAll();
}

export function inferFormKindFromAnswers(
  answers: FormAnswers,
): InteractiveFormKind | null {
  if (firstString(answers.url)) return "dl_request";
  if (firstString(answers.resi)) return "cekresi_track";
  if (firstString(answers.from) && firstString(answers.to)) return "kurs_convert";
  if (firstString(answers.archetype)) return "rpg_setup";
  if (
    firstString(answers.message) &&
    (firstString(answers.time_preset) ||
      firstString(answers.custom_time) ||
      firstString(answers.delivery))
  ) {
    return "remind_create";
  }
  if (
    firstString(answers.city) &&
    (firstString(answers.view) || firstString(answers.date))
  ) {
    return "tix_search";
  }
  return null;
}

function shouldBypassCooldownForInteractiveCmd(commandBody: string): boolean {
  return (
    /^(yts|ytsearch)\s+\d+/i.test(commandBody) ||
    /^(audiofx|afx)\s+\S+/i.test(commandBody) ||
    /^(rps)\s+(batu|kertas|gunting|join|stop)/i.test(commandBody) ||
    /^(rpg)\s+/i.test(commandBody) ||
    /^(hangman|hm)\s+(join|status|leave|stop)/i.test(commandBody) ||
    /^(pdf)\s+(done|status|cancel)/i.test(commandBody) ||
    /^(stickerpack|spack)\s+(done|status|cancel)/i.test(commandBody)
  );
}

function isAuthorizedUser(
  allowedIds: readonly string[],
  senderIds: readonly string[],
): boolean {
  const normalizedSenders = new Set(senderIds.map(normalizeId));
  return allowedIds.some((id) => normalizedSenders.has(id));
}

export function buildCommandFromFormAnswers(
  kind: InteractiveFormKind,
  answers: FormAnswers,
): string | null {
  switch (kind) {
    case "rpg_setup": {
      const rawMode = firstString(answers.mode).toLowerCase();
      const mode = rawMode.includes("party") ? "party" : "solo";
      const rawArchetype = firstString(answers.archetype).toLowerCase();
      const archetype = rawArchetype.includes("dukun")
        ? "dukun"
        : rawArchetype.includes("penjelajah")
          ? "penjelajah"
          : "pendekar";
      const heroName = firstString(answers.hero_name)
        .replace(/\s+/g, " ")
        .slice(0, 24);
      if (mode === "party") {
        return `rpg mulai party ${archetype}`.trim();
      }
      const parts = ["rpg", "mulai", "solo", archetype];
      if (heroName) parts.push(heroName);
      return parts.join(" ");
    }
    case "remind_create": {
      const rawPreset = firstString(answers.time_preset);
      const lowerPreset = rawPreset.toLowerCase();
      const preset =
        lowerPreset.includes("custom") || lowerPreset.includes("tulis waktu")
          ? "custom"
          : lowerPreset.includes("besok pagi")
            ? "besok pagi"
            : rawPreset;
      const customTime = firstString(answers.custom_time);
      const rawDelivery = firstString(answers.delivery).toLowerCase();
      const delivery = rawDelivery.includes("native") ? "native" : "cron";
      const message = firstString(answers.message).replace(/\s+/g, " ");
      const timePhrase = preset && preset !== "custom" ? preset : customTime;
      if (!timePhrase || !message) return null;
      const flag = delivery === "native" ? "--native " : "";
      return `remind ${flag}${timePhrase} | ${message}`;
    }
    case "tix_search": {
      const city = firstString(answers.city) || "JAKARTA";
      const rawView = firstString(answers.view).toLowerCase();
      const view = rawView.includes("katalog")
        ? "katalog"
        : rawView.includes("upcoming") || rawView.includes("segera")
          ? "upcoming"
          : rawView.includes("bioskop")
            ? "bioskop"
            : "film";
      const rawDate = firstString(answers.date).toLowerCase();
      const date = rawDate.includes("besok")
        ? "besok"
        : rawDate.includes("lusa")
          ? "lusa"
          : !rawDate || rawDate.includes("today") || rawDate.includes("hari ini")
            ? "today"
            : rawDate;
      const dateArg = date === "today" ? "" : ` ${date}`;
      const citySlug = city.toLowerCase().replace(/\s+/g, " ").trim();
      if (view === "katalog") {
        return `tix katalog @${citySlug}${dateArg}`;
      }
      if (view === "upcoming") {
        return `tix film @${citySlug}${dateArg} --upcoming`;
      }
      if (view === "bioskop") {
        return `tix bioskop @${citySlug}`;
      }
      return `tix film @${citySlug}${dateArg} --now`;
    }
    case "dl_request": {
      const rawUrl = firstString(answers.url);
      const urlMatch = rawUrl.match(/https?:\/\/\S+/i);
      if (!urlMatch) return null;
      const url = urlMatch[0];
      const mode = firstString(answers.mode).toLowerCase() || "video";
      const extra = firstString(answers.extra).toLowerCase();
      const flags: string[] = [];
      if (
        mode.includes("doc_audio") ||
        (mode.includes("dokumen") &&
          (mode.includes("audio") || mode.includes("mp3")))
      ) {
        flags.push("audio", "--doc");
      } else if (mode.includes("doc_video") || mode.includes("dokumen")) {
        flags.push("--doc");
      } else if (
        mode.includes("audio") ||
        mode.includes("ogg") ||
        mode.includes("opus")
      ) {
        flags.push("audio");
      }
      if (extra === "curl_ua" || extra.includes("curl")) {
        flags.push("--curl-ua");
      }
      return ["dl", ...flags, url].join(" ");
    }
    case "cekresi_track": {
      const rawCourier = (firstString(answers.courier) || "spx").toLowerCase();
      const courier =
        rawCourier.includes("shopee") || rawCourier.includes("spx")
          ? "spx"
          : rawCourier.replace(/[^a-z0-9_-]/g, "");
      const resi = firstString(answers.resi).replace(/\s+/g, "");
      if (!courier || !resi) return null;
      return `cekresi ${courier} ${resi}`;
    }
    case "kurs_convert": {
      const fromRaw = firstString(answers.from);
      const toRaw = firstString(answers.to);
      const from = fromRaw.match(/^([A-Za-z]{2,6})\b/)?.[1]?.toUpperCase() ?? "";
      const to = toRaw.match(/^([A-Za-z]{2,6})\b/)?.[1]?.toUpperCase() ?? "";
      const amount = (firstString(answers.amount) || "1").replace(/\s+/g, "");
      if (!from || !to) return null;
      return `kurs ${amount} ${from} ${to}`;
    }
  }
}

export async function handleInteractiveResponse(
  commandHandler: CommandHandler,
  sock: WebSocketInfo,
  jid: string,
  user: string,
  msg: proto.IWebMessageInfo,
): Promise<boolean> {
  const tap = normalizeInteractiveTap(msg);
  if (!tap) return false;

  const config = await getCurrentConfig();
  const senderIds = getEffectiveUserIds(user, msg);

  if (tap.kind === "button" || tap.kind === "list") {
    const rawId = tap.id.trim();

    // 1. Namespaced bot command execution
    if (rawId.startsWith("cmd:")) {
      const commandBody = rawId.slice(4).trim();
      if (
        !commandBody ||
        commandBody.length > MAX_CMD_LENGTH ||
        /[\r\n]/.test(commandBody)
      ) {
        log.warn(`Rejected unsafe interactive cmd payload from ${user} in ${jid}`);
        return true;
      }
      const dedupKey = `${normalizeId(user)}:${jid}:${rawId}:${tap.quotedId ?? ""}`;
      const lastTapAt = recentCmdTaps.get<number>(dedupKey);
      const now = Date.now();
      if (typeof lastTapAt === "number" && now - lastTapAt < DUPLICATE_CMD_TAP_MS) {
        log.debug(`Suppressed duplicate interactive tap '${rawId}' from ${user} in ${jid}`);
        return true;
      }
      recentCmdTaps.set(dedupKey, now);

      await commandHandler.handleCommand(
        `${config.prefix}${commandBody}`,
        jid,
        user,
        sock,
        msg,
        shouldBypassCooldownForInteractiveCmd(commandBody)
          ? { bypassCooldown: true }
          : undefined,
      );
      return true;
    }

    // 2. Single-use, owner+chat bound MCP confirmation buttons
    if (rawId.startsWith("mcp:approve:") || rawId.startsWith("mcp:cancel:")) {
      const isApprove = rawId.startsWith("mcp:approve:");
      const token = rawId.slice(isApprove ? "mcp:approve:".length : "mcp:cancel:".length).trim();
      const entry = mcpApprovals.get<PendingMcpApproval>(token);

      if (!entry) {
        await sock.sendMessage(jid, {
          text: `${config.emoji.error} Permintaan konfirmasi sudah kedaluwarsa atau sudah dipakai.`,
        });
        return true;
      }

      if (entry.jid !== jid || !isAuthorizedUser(entry.userIds, senderIds)) {
        await sock.sendMessage(jid, {
          text: `${config.emoji.error} Hanya pengguna yang memulai aksi ini yang dapat menyetujui atau membatalkannya.`,
        });
        return true;
      }

      // Single-use: consume immediately
      mcpApprovals.del(token);

      if (!isApprove) {
        clearPendingConfirmations(entry.sessionKey);
        await sock.sendMessage(jid, {
          text: `${config.emoji.error} Aksi MCP (${entry.toolNames.join(", ")}) dibatalkan.`,
        });
        return true;
      }

      await commandHandler.handleCommand(
        `${config.prefix}ai Ya, saya setujui eksekusi aksi yang tertunda.`,
        jid,
        user,
        sock,
        msg,
        { bypassCooldown: true },
      );
      return true;
    }

    // 3. Single-use, owner+chat bound downloader format picker buttons
    if (rawId.startsWith("dl:")) {
      const parts = rawId.split(":");
      const token = parts[1]?.trim() ?? "";
      const mode = parts[2]?.trim().toLowerCase() ?? "";
      if (!["video", "audio", "doc"].includes(mode)) {
        return true;
      }
      const entry = pendingDownloadUrls.get<PendingDownloadChoice>(token);
      if (!entry) {
        await sock.sendMessage(jid, {
          text: `${config.emoji.error} Pilihan unduhan sudah kedaluwarsa atau sudah dipakai. Kirim ulang link dengan *${config.prefix}dl pick <url>*.`,
        });
        return true;
      }
      if (entry.jid !== jid || !isAuthorizedUser(entry.userIds, senderIds)) {
        await sock.sendMessage(jid, {
          text: `${config.emoji.error} Hanya pengguna yang mengirim link ini yang dapat memilih format unduhan.`,
        });
        return true;
      }
      pendingDownloadUrls.del(token);
      const flags = mode === "audio" ? "audio " : mode === "doc" ? "--doc " : "";
      await commandHandler.handleCommand(
        `${config.prefix}dl ${flags}${entry.url}`,
        jid,
        user,
        sock,
        msg,
        { bypassCooldown: true },
      );
      return true;
    }

    return false;
  }

  // 3. Interactive form submission
  if (tap.kind === "form") {
    let context: PendingFormContext | undefined;
    let matchedByUserFallback = false;

    // Primary: match by quoted form message ID (supports Group -> DM & multi-member group forms)
    if (tap.quotedId) {
      context = pendingForms.get<PendingFormContext>(formMessageKey(tap.quotedId));
    }

    // Secondary: same-chat user key
    if (!context) {
      for (const id of senderIds) {
        const hit = pendingForms.get<PendingFormContext>(formCacheKey(jid, id));
        if (hit) {
          context = hit;
          matchedByUserFallback = true;
          break;
        }
      }
    }

    // Tertiary: cross-chat user fallback (e.g. Android Group -> DM without stanzaId)
    if (!context) {
      for (const id of senderIds) {
        const hit = pendingForms.get<PendingFormContext>(formUserKey(id));
        if (hit) {
          context = hit;
          matchedByUserFallback = true;
          break;
        }
      }
    }

    if (context) {
      const isAuthorized =
        matchedByUserFallback ||
        isAuthorizedUser(context.userIds, senderIds) ||
        (context.allowAnyGroupMember && context.originJid.endsWith("@g.us"));
      if (!isAuthorized) {
        return false;
      }
    }

    const formKind = context?.kind ?? inferFormKindFromAnswers(tap.answers);
    if (!formKind) {
      log.debug(`Received form response with no pending form for ${user} in ${jid}`);
      return false;
    }

    const effectiveOriginJid =
      context?.originJid ??
      (tap.quotedRemoteJid?.endsWith("@g.us") ? tap.quotedRemoteJid : jid);

    // Clear per-user keys for the submitter (keep msg:<id> active for group forms until TTL)
    clearPendingFormsForUser(effectiveOriginJid, senderIds);
    clearPendingFormsForUser(jid, senderIds);
    if (context?.messageId && !context.allowAnyGroupMember) {
      pendingForms.del(formMessageKey(context.messageId));
    }

    const commandBody = buildCommandFromFormAnswers(formKind, tap.answers);
    if (!commandBody) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Data form belum lengkap. Silakan coba kirim ulang form-nya.`,
      });
      return true;
    }

    let targetJid = jid;
    if (
      formKind === "rpg_setup" &&
      commandBody.startsWith("rpg mulai party") &&
      !jid.endsWith("@g.us") &&
      effectiveOriginJid.endsWith("@g.us")
    ) {
      targetJid = effectiveOriginJid;
      await sock.sendMessage(jid, {
        text: "✅ Setup Party RPG diterima, memproses di grup...",
      });
    }

    await commandHandler.handleCommand(
      `${config.prefix}${commandBody}`,
      targetJid,
      user,
      sock,
      msg,
      { bypassCooldown: true },
    );
    return true;
  }

  return false;
}
