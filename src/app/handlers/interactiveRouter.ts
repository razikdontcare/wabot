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
  jid: string;
  userIds: string[];
}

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

export function registerPendingForm(input: {
  kind: InteractiveFormKind;
  jid: string;
  userIds: string[];
}): void {
  const normalizedIds = Array.from(
    new Set(input.userIds.map(normalizeId).filter(Boolean)),
  );
  const entry: PendingFormContext = {
    kind: input.kind,
    jid: input.jid,
    userIds: normalizedIds,
  };
  for (const id of normalizedIds) {
    pendingForms.set(formCacheKey(input.jid, id), entry);
  }
}

export function clearPendingFormsForUser(jid: string, userIds: string[]): void {
  for (const id of userIds) {
    pendingForms.del(formCacheKey(jid, id));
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
      const mode = firstString(answers.mode).toLowerCase();
      const archetype = firstString(answers.archetype).toLowerCase() || "pendekar";
      const heroName = firstString(answers.hero_name).replace(/\s+/g, " ").slice(0, 24);
      if (mode === "party") {
        return `rpg mulai party ${archetype}`.trim();
      }
      const parts = ["rpg", "mulai", "solo", archetype];
      if (heroName) parts.push(heroName);
      return parts.join(" ");
    }
    case "remind_create": {
      const preset = firstString(answers.time_preset);
      const customTime = firstString(answers.custom_time);
      const delivery = firstString(answers.delivery).toLowerCase();
      const message = firstString(answers.message).replace(/\s+/g, " ");
      const timePhrase =
        preset && preset !== "custom" ? preset : customTime;
      if (!timePhrase || !message) return null;
      const flag = delivery === "native" ? "--native " : "";
      return `remind ${flag}${timePhrase} | ${message}`;
    }
    case "tix_search": {
      const city = firstString(answers.city) || "JAKARTA";
      const view = firstString(answers.view).toLowerCase() || "film";
      const date = firstString(answers.date).toLowerCase() || "today";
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
      const url = firstString(answers.url);
      if (!/^https?:\/\/\S+$/i.test(url)) return null;
      const mode = firstString(answers.mode).toLowerCase() || "video";
      const extra = firstString(answers.extra).toLowerCase();
      const flags: string[] = [];
      if (mode === "audio") flags.push("audio");
      else if (mode === "doc_video") flags.push("--doc");
      else if (mode === "doc_audio") flags.push("audio", "--doc");
      if (extra === "curl_ua") flags.push("--curl-ua");
      return ["dl", ...flags, url].join(" ");
    }
    case "cekresi_track": {
      const courier = (firstString(answers.courier) || "spx")
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "");
      const resi = firstString(answers.resi).replace(/\s+/g, "");
      if (!courier || !resi) return null;
      return `cekresi ${courier} ${resi}`;
    }
    case "kurs_convert": {
      const from = firstString(answers.from).replace(/\s+/g, "").toUpperCase();
      const to = firstString(answers.to).replace(/\s+/g, "").toUpperCase();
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
      await commandHandler.handleCommand(
        `${config.prefix}${commandBody}`,
        jid,
        user,
        sock,
        msg,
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
      );
      return true;
    }

    return false;
  }

  // 3. Interactive form submission
  if (tap.kind === "form") {
    let context: PendingFormContext | undefined;
    for (const id of senderIds) {
      const hit = pendingForms.get<PendingFormContext>(formCacheKey(jid, id));
      if (hit) {
        context = hit;
        break;
      }
    }

    if (!context) {
      log.debug(`Received form response with no pending form for ${user} in ${jid}`);
      return false;
    }

    if (context.jid !== jid || !isAuthorizedUser(context.userIds, senderIds)) {
      return false;
    }

    clearPendingFormsForUser(jid, context.userIds);

    const commandBody = buildCommandFromFormAnswers(context.kind, tap.answers);
    if (!commandBody) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Data form belum lengkap. Silakan coba kirim ulang form-nya.`,
      });
      return true;
    }

    await commandHandler.handleCommand(
      `${config.prefix}${commandBody}`,
      jid,
      user,
      sock,
      msg,
    );
    return true;
  }

  return false;
}
