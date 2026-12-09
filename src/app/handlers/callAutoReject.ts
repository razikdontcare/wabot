import type { WACallEvent } from "baileys";
import NodeCache from "node-cache";
import {
  BotConfig,
  getCurrentConfig,
  log,
} from "../../infrastructure/config/config.js";

export const CALL_DEDUPE_TTL_SECONDS = 120;
export const CALL_REPLY_COOLDOWN_SECONDS = 60;

export interface CallRejectSocket {
  rejectCall: (callId: string, callFrom: string) => Promise<void>;
  sendMessage: (
    jid: string,
    content: { text: string },
  ) => Promise<unknown>;
}

export interface CallReplyConfig {
  name: string;
  prefix: string;
}

export function buildCallRejectReply(options: {
  botName: string;
  prefix: string;
  isVideo?: boolean;
}): string {
  const callKind = options.isVideo ? "panggilan video" : "panggilan suara";
  return (
    `📞 Maaf, *${options.botName}* adalah bot otomatis sehingga belum dapat menerima ${callKind}.\n\n` +
    `Silakan kirim pesan teks saja atau ketik *${options.prefix}help* untuk melihat daftar perintah yang tersedia. Terima kasih! 🙏`
  );
}

export function createCallAutoRejectHandler(deps?: {
  handledCallsCache?: NodeCache;
  replyCooldownCache?: NodeCache;
  getConfig?: () => Promise<CallReplyConfig>;
}) {
  const handledCallsCache =
    deps?.handledCallsCache ??
    new NodeCache({ stdTTL: CALL_DEDUPE_TTL_SECONDS, useClones: false });
  const replyCooldownCache =
    deps?.replyCooldownCache ??
    new NodeCache({ stdTTL: CALL_REPLY_COOLDOWN_SECONDS, useClones: false });
  const loadConfig =
    deps?.getConfig ??
    (() => getCurrentConfig().catch(() => BotConfig));

  return async function handleIncomingCalls(
    sock: CallRejectSocket,
    events: WACallEvent[],
  ): Promise<void> {
    for (const call of events) {
      if (call.status !== "offer") continue;
      if (call.offline) continue;
      if (!call.id || !call.from) continue;

      // Dedupe repeated offer stanzas for the same call ID.
      if (handledCallsCache.get(call.id)) continue;
      handledCallsCache.set(call.id, true);

      const callKind = call.isVideo ? "video" : "voice";
      log.info(
        `Incoming ${call.isGroup ? "group " : ""}${callKind} call from ${call.from} (id=${call.id}); auto-rejecting`,
      );

      try {
        await sock.rejectCall(call.id, call.from);
      } catch (error) {
        log.error(
          `Failed to reject incoming call ${call.id} from ${call.from}:`,
          error,
        );
        continue;
      }

      // Silently decline group call offers so we don't spam group chats or callers.
      if (call.isGroup) continue;

      const replyTarget = call.from;
      const cooldownKey = call.callerPn || call.from;
      if (replyCooldownCache.get(cooldownKey)) continue;
      replyCooldownCache.set(cooldownKey, true);

      try {
        const cfg = await loadConfig();
        const text = buildCallRejectReply({
          botName: cfg.name || BotConfig.name,
          prefix: cfg.prefix || BotConfig.prefix,
          isVideo: call.isVideo,
        });
        await sock.sendMessage(replyTarget, { text });
      } catch (error) {
        log.warn(
          `Call ${call.id} rejected, but failed to send polite reply to ${replyTarget}:`,
          error,
        );
      }
    }
  };
}

export const handleIncomingCalls = createCallAutoRejectHandler();
