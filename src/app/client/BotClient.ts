import { MongoClient } from "mongodb";
import { CommandUsageService } from "../../domain/services/CommandUsageService.js";
import {
  AuthenticationState,
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  isJidBroadcast,
  makeWASocket,
  proto,
  type SocketConfig,
} from "baileys";
import { CommandHandler } from "../handlers/CommandHandler.js";
import { handleIncomingCalls } from "../handlers/callAutoReject.js";
import { handleStickerAudioReply } from "../handlers/stickerAudioReplies.js";
import { handleInteractiveResponse } from "../handlers/interactiveRouter.js";
import { handlePendingLocationReply } from "../handlers/locationReplies.js";
import { handleStickerPackPassiveMedia } from "../handlers/stickerPackSessions.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  BotConfig,
  getCurrentConfig,
  log,
} from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { Boom } from "@hapi/boom";
import { useMongoDBAuthState } from "../../infrastructure/config/auth.js";
import {
  closeMongoClient,
  getMongoClient,
} from "../../infrastructure/config/mongo.js";
import NodeCache from "node-cache";
import { setCommandHandler } from "../../shared/utils/ai_tools.js";
import { isTrackedAIMessageId } from "../../shared/utils/aiReplyTracker.js";
import { rememberPushName } from "../../shared/utils/pushNameStore.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";

// Import the broadcast function

let broadcastQRUpdate: // eslint-disable-next-line @typescript-eslint/no-explicit-any
((type: "new_qr" | "connected" | "disconnected", data?: any) => void) | null =
  null;

// Dynamically import to avoid circular dependency
import("../../api.js")
  .then((module) => {
    broadcastQRUpdate = module.broadcastQRUpdate;
  })
  .catch(() => {
    // API module not available, continue without broadcasting
  });

const createSilentLogger = (): SocketConfig["logger"] => {
  const noop = () => {};
  const silentLogger: SocketConfig["logger"] = {
    level: "silent",
    child: () => silentLogger,
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
  };
  return silentLogger;
};

const logger = createSilentLogger();

// Maximum number of reconnection attempts
const MAX_RECONNECT_ATTEMPTS = 5;
// Delay between reconnection attempts (in ms)
const RECONNECT_INTERVAL = 3000;

export const DEFAULT_RECENT_MESSAGE_CACHE: NonNullable<
  SocketConfig["recentMessageCache"]
> = {
  maxMessages: 512,
};

export type DisconnectAction = "logout" | "stop" | "reconnect";

/**
 * Maps a Baileys v7.2.0+ DisconnectReason status code to the bot's recovery action:
 * - `loggedOut` (401): clear credentials and start fresh pairing.
 * - `connectionReplaced` (440): stop reconnecting while keeping credentials intact.
 * - Everything else (including `connectionLost` 408 and `badSession` 500): reconnect with backoff.
 */
export function classifyDisconnectAction(
  statusCode: number | undefined,
): DisconnectAction {
  if (statusCode === DisconnectReason.loggedOut) {
    return "logout";
  }
  if (statusCode === DisconnectReason.connectionReplaced) {
    return "stop";
  }
  return "reconnect";
}

export async function ensureMessagesIndexes(collection: {
  createIndex: (
    indexSpec: Record<string, 1 | -1>,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
  dropIndex: (indexName: string) => Promise<unknown>;
}): Promise<void> {
  await collection
    .createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 7 * 24 * 60 * 60 }, // 7 days
    )
    .catch((err) => log.error("Failed to create messages TTL index:", err));

  // Migrate legacy (remoteJid, id) unique index to include fromMe (Baileys v7.2.0).
  await collection.dropIndex("remoteJid_1_id_1").catch((err: unknown) => {
    const code = (err as { code?: number; codeName?: string })?.code;
    const codeName = (err as { codeName?: string })?.codeName;
    if (
      code !== 27 &&
      code !== 26 &&
      codeName !== "IndexNotFound" &&
      codeName !== "NamespaceNotFound"
    ) {
      log.warn("Failed to drop legacy messages unique index:", err);
    }
  });

  await collection
    .createIndex({ remoteJid: 1, id: 1, fromMe: 1 }, { unique: true })
    .catch((err) => log.error("Failed to create messages unique index:", err));

  await collection
    .createIndex({ remoteJid: 1, createdAt: -1 })
    .catch((err) => log.error("Failed to create messages chat index:", err));
}

export class BotClient {
  public currentQR: string | null = null; // Store current QR code
  public sock: WebSocketInfo | null = null;
  private commandHandler: CommandHandler;
  private readonly sessionService: SessionService;
  private botId: string | null = null;
  private reconnectAttempts: number = 0;
  private authState: {
    state: AuthenticationState;
    saveCreds: () => Promise<void>;
    removeCreds: () => Promise<void>;
    close: () => Promise<void>;
  } | null = null;
  private usageService: CommandUsageService | null = null;
  private mongoClient: MongoClient | null = null;
  private groupCache = new NodeCache({ stdTTL: 5 * 60, useClones: false });

  constructor() {
    this.sessionService = new SessionService();
    this.commandHandler = new CommandHandler(this.sessionService);

    // Set the command handler instance for AI tools
    setCommandHandler(this.commandHandler);

    // Wait for command handler initialization
    this.commandHandler
      .waitForInitialization()
      .then(() => {
        log.info("CommandHandler initialized successfully");
      })
      .catch((error) => {
        log.error("Failed to initialize CommandHandler:", error);
      });
  }

  async start() {
    try {
      // Close previous auth if exists
      // if (this.authState) {
      //   await this.authState
      //     .close()
      //     .catch((err) => log.error("Error closing previous auth state:", err));
      // }

      // Connect to MongoDB and initialize auth state
      log.info("Initializing WhatsApp connection...");

      if (this.sock) {
        this.sock.end(new Error("Restarting connection"));
        this.sock = null;
      }

      const { version, isLatest, error } = await fetchLatestWaWebVersion({
        signal: AbortSignal.timeout(10_000),
      });
      if (!isLatest) {
        throw new Error("Could not fetch the current WhatsApp Web version", {
          cause: error,
        });
      }
      log.info(`Using WhatsApp Web version ${version.join(".")}`);

      try {
        // Use shared MongoClient for usage stats and auth
        this.mongoClient = await getMongoClient();
        this.usageService = new CommandUsageService(this.mongoClient);

        // Ensure TTL and composite (remoteJid, id, fromMe) indexes on messages collection
        const dbName = process.env.NODE_ENV !== "production"
          ? `${BotConfig.sessionName}_dev`
          : BotConfig.sessionName;
        const db = this.mongoClient.db(dbName);
        await ensureMessagesIndexes(db.collection("messages"));

        this.authState = await useMongoDBAuthState(
          // process.env.MONGO_URI!,
          process.env.NODE_ENV !== "production"
            ? `${BotConfig.sessionName}_dev`
            : undefined,
          process.env.NODE_ENV !== "production" ? "auth_dev_" : undefined,
        );

        const { state } = this.authState;

        this.commandHandler = new CommandHandler(
          this.sessionService,
          this.usageService,
        );
        await this.commandHandler.waitForInitialization();
        setCommandHandler(this.commandHandler);
        log.info("CommandHandler re-initialized successfully");

        // Create a new socket connection
        this.sock = makeWASocket({
          auth: state,
          // printQRInTerminal: true,
          logger,
          version,
          syncFullHistory: false,
          connectTimeoutMs: 60000, // Allow more time for initial connection
          keepAliveIntervalMs: 10000, // More frequent keep-alive pings
          retryRequestDelayMs: 2000, // Retry delay for failed requests
          browser: Browsers.macOS("Desktop"),
          markOnlineOnConnect: true,
          recentMessageCache: DEFAULT_RECENT_MESSAGE_CACHE,
          shouldIgnoreJid: (jid) => isJidBroadcast(jid),
          patchMessageBeforeSending: (message, _jids) => {
            // The function should only return the modified message, not an array
            // We'll just keep the original message unchanged
            return message;
          },
          getMessage: async (key) => {
            if (key.remoteJid && key.id) {
              try {
                const activeClient = await getMongoClient();
                const dbName = process.env.NODE_ENV !== "production"
                  ? `${BotConfig.sessionName}_dev`
                  : BotConfig.sessionName;
                const db = activeClient.db(dbName);
                const filter: {
                  remoteJid: string;
                  id: string;
                  fromMe?: boolean;
                } = {
                  remoteJid: key.remoteJid,
                  id: key.id,
                };
                if (typeof key.fromMe === "boolean") {
                  filter.fromMe = key.fromMe;
                }
                const doc = await db.collection("messages").findOne(
                  filter,
                  { promoteBuffers: true },
                );
                return (doc?.message as proto.IMessage) || undefined;
              } catch (error) {
                log.error("Failed to get message from database:", error);
              }
            }
            return undefined;
          },
          cachedGroupMetadata: async (jid) => this.groupCache.get(jid),
        });

        this.botId = this.sock.authState.creds.me?.id.split(":")[0] || null;

        // this.store.bind(this.sock.ev);
      } catch (error) {
        log.error("Failed to initialize WhatsApp session:", error);
        // Wait before trying to reconnect
        setTimeout(() => this.start(), RECONNECT_INTERVAL);
        return;
      }

      // Handle connection updates
      this.sock.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // Display QR code refresh info if a new QR is generated
        if (qr) {
          log.info("New QR code generated, please scan with WhatsApp app");
          // Store the QR code for API access
          this.currentQR = qr;
          // Reset reconnect attempts when a new QR is shown
          this.reconnectAttempts = 0;

          // Broadcast QR update to SSE clients
          if (broadcastQRUpdate) {
            broadcastQRUpdate("new_qr", { hasQR: true });
          }
        }

        if (connection === "close") {
          const statusCode = (lastDisconnect?.error as Boom)?.output
            ?.statusCode;
          const action = classifyDisconnectAction(statusCode);

          log.warn(
            "Connection closed due to %s (statusCode=%s), recovery action: %s",
            lastDisconnect?.error?.message,
            statusCode ?? "unknown",
            action,
          );

          if (action === "reconnect") {
            // Implement progressive reconnect with exponential backoff
            this.reconnectAttempts++;

            if (this.reconnectAttempts <= MAX_RECONNECT_ATTEMPTS) {
              const delay = Math.min(
                RECONNECT_INTERVAL * Math.pow(1.5, this.reconnectAttempts - 1),
                60000, // Maximum 1 minute delay
              );

              log.info(
                `Reconnecting (attempt ${
                  this.reconnectAttempts
                }/${MAX_RECONNECT_ATTEMPTS}) in ${Math.round(delay / 1000)}s...`,
              );

              this.cleanupSocket();

              setTimeout(() => this.start(), delay);
            } else {
              const fallbackDelay = 60000;
              log.warn(
                `Exceeded maximum reconnection attempts (${MAX_RECONNECT_ATTEMPTS}). Keeping credentials and retrying in ${Math.round(fallbackDelay / 1000)}s indefinitely...`,
              );
              this.cleanupSocket();
              setTimeout(() => this.start(), fallbackDelay);
            }
          } else if (action === "stop") {
            log.error(
              "Session replaced by another active client (statusCode=440). Halting auto-reconnect and keeping credentials intact to prevent a reconnect loop.",
            );
            this.currentQR = null;
            this.cleanupSocket();
            if (broadcastQRUpdate) {
              broadcastQRUpdate("disconnected", {
                hasQR: false,
                connected: false,
                reason: "connectionReplaced",
              });
            }
          } else {
            this.resetAndLogout();
          }
        } else if (connection === "open") {
          // Reset reconnect attempts on successful connection
          this.reconnectAttempts = 0;
          // Clear QR code when connected
          this.currentQR = null;

          // Broadcast connection success to SSE clients
          if (broadcastQRUpdate) {
            broadcastQRUpdate("connected", { hasQR: false, connected: true });
          }

          log.info(
            `Connected to WhatsApp as ${this.botId} with session name ${BotConfig.sessionName}`,
          );
          log.info(`Bot Name: ${BotConfig.name}`);
          log.info(`Prefix: ${BotConfig.prefix}`);

          // Initialize VIP cleanup scheduler
          const {
            scheduleVIPCleanup,
            scheduleReminderCheck,
            scheduleNexaFollowUps,
            scheduleFreeGamesNotification,
            scheduleGempaNotification,
          } = await import("../../infrastructure/config/scheduler.js");
          scheduleVIPCleanup();
          log.info("VIP cleanup scheduler initialized");

          // Initialize reminder checker
          scheduleReminderCheck();
          scheduleNexaFollowUps();
          log.info("Reminder checker initialized");

          // Initialize free games notifier
          scheduleFreeGamesNotification();
          log.info("Free games notifier initialized");

          // Initialize BMKG gempa notifier
          scheduleGempaNotification();
          log.info("BMKG gempa notifier initialized");
        }
      });

      this.sock.ev.on("creds.update", this.authState.saveCreds);

      // Keep contact pushNames/notify names cached for both PN & LID identities
      const cacheContacts = (
        contacts: Array<{
          id?: string;
          lid?: string;
          phoneNumber?: string;
          notify?: string;
          name?: string;
        }>,
      ) => {
        for (const c of contacts) {
          const displayName = c.notify?.trim() || c.name?.trim();
          if (displayName) {
            rememberPushName([c.id, c.lid, c.phoneNumber], displayName);
          }
        }
      };
      this.sock.ev.on("contacts.upsert", cacheContacts);
      this.sock.ev.on("contacts.update", cacheContacts);
      this.sock.ev.on("messaging-history.set", ({ contacts, messages }) => {
        if (Array.isArray(contacts)) {
          cacheContacts(contacts);
        }
        if (Array.isArray(messages)) {
          for (const m of messages) {
            if (!m.key?.fromMe && m.pushName?.trim()) {
              const sender = m.key?.participant || m.key?.remoteJid || "";
              rememberPushName(getEffectiveUserIds(sender, m), m.pushName);
            }
          }
        }
      });

      this.sock.ev.on("messages.upsert", async ({ messages, type }) => {
        try {
          // Store all messages to MongoDB message store
          for (const m of messages) {
            if (m.message) {
              await this.saveMessageToDb(m);
            }
          }

          if (type != "notify") return;
          for (const m of messages) {
            if (!m.message) continue;

            const baseText = this.extractTextFromMessage(m.message);
            const baseJid = m.key.remoteJid!;
            const baseUser = m.key.participant || baseJid;

            // Passive PDF session ingestion: if user has active pdf session and sends image without command prefix
            const session = await this.sessionService.getSession(
              baseJid,
              baseUser,
            );
            if (session && session.game === "pdf" && m.message.imageMessage) {
              const cfg = await getCurrentConfig().catch(() => BotConfig);
              const startsWithPrefix = [
                cfg.prefix,
                ...cfg.alternativePrefixes,
              ].some((p) => baseText.startsWith(p));
              if (!startsWithPrefix) {
                try {
                  const { PdfCommand } = await import(
                    "../commands/PdfCommand.js"
                  );
                  const pdfCmd = new PdfCommand();
                  await pdfCmd.handleAddImage(
                    this.sessionService,
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    m as any,
                    baseUser,
                    baseJid,
                    this.sock!,
                    cfg,
                  );
                  continue; // Skip normal command handling for this message
                } catch (err) {
                  log.error("Passive PDF image ingestion failed:", err);
                }
              }
            }

            // Get current config for allowFromMe check
            const config = await getCurrentConfig().catch(() => BotConfig);
            if (m.key.fromMe && !config.allowFromMe) continue;
            if (
              await handleInteractiveResponse(
                this.commandHandler,
                this.sock!,
                baseJid,
                baseUser,
                m,
              )
            ) {
              continue;
            }
            if (
              await handlePendingLocationReply(
                this.sock!,
                baseJid,
                baseUser,
                m,
              )
            ) {
              continue;
            }
            if (await handleStickerAudioReply(this.sock!, baseJid, baseUser, m))
              continue;
            if (
              await handleStickerPackPassiveMedia(
                this.sock!,
                baseJid,
                baseUser,
                m,
              )
            ) {
              continue;
            }

            const mentionedJids = [
              ...(m.message?.extendedTextMessage?.contextInfo?.mentionedJid ||
                []),
              ...(m.message?.imageMessage?.contextInfo?.mentionedJid || []),
              ...(m.message?.videoMessage?.contextInfo?.mentionedJid || []),
              ...(m.message?.documentMessage?.contextInfo?.mentionedJid || []),
            ];

            const mentionIds = [
              this.botId,
              process.env.BOT_LID,
              "94726124498981",
            ].filter((id): id is string => Boolean(id));

            const botMentionedViaMetadata =
              mentionIds.length > 0 &&
              mentionedJids.some(
                (mentionedJid) =>
                  mentionIds.includes(mentionedJid.split("@")[0].split(":")[0]),
              );

            const botMentionedInText =
              mentionIds.length > 0 &&
              mentionIds.some((mentionId) => baseText.includes(`@${mentionId}`));

            if (
              config.allowMentionPrefix &&
              mentionIds.length > 0 &&
              (botMentionedViaMetadata || botMentionedInText)
            ) {
              const commandText = this.extractCommandFromMention(
                baseText,
                mentionIds,
              );
              if (commandText) {
                // Determine if user explicitly invoked the AI command (e.g., "ai" or "ask").
                const tokens = commandText.trim().split(/\s+/);
                let firstToken = tokens[0] ? tokens[0].toLowerCase() : "";
                const knownPrefixes = [
                  config.prefix,
                  ...config.alternativePrefixes,
                ].filter(Boolean);
                // If the user included command prefix (e.g., "!ai" or "/ai"), strip it for comparison.
                for (const prefix of knownPrefixes) {
                  if (firstToken.startsWith(prefix)) {
                    firstToken = firstToken.slice(prefix.length);
                    break;
                  }
                }
                const aiCommandNames = ["ai", "ask"];
                let routedCommand: string;
                if (aiCommandNames.includes(firstToken)) {
                  // Explicit AI command: preserve user's intent
                  routedCommand = config.prefix + commandText;
                } else {
                  // Implicit mention: treat the full text as an AI prompt
                  routedCommand = config.prefix + "ai " + commandText;
                }

                await this.commandHandler.handleCommand(
                  routedCommand,
                  baseJid,
                  baseUser,
                  this.sock!,
                  m,
                );
              }
              continue;
            }

            if (await this.commandHandler.isCommand(baseText)) {
              await this.commandHandler.handleCommand(
                baseText,
                baseJid,
                baseUser,
                this.sock!,
                m,
              );
              continue;
            }

            // Reply-to-bot continuation: direct replies to a bubble sent by !ai
            // continue the AI conversation seamlessly in both DM and groups
            // (skipped when user has an active game/PDF session).
            if (!session) {
              const quotedAiId = this.extractQuotedStanzaId(m.message);
              const hasFollowUpInput = Boolean(
                baseText.trim() || this.hasSupportedAIMedia(m.message),
              );
              if (
                quotedAiId &&
                isTrackedAIMessageId(quotedAiId) &&
                hasFollowUpInput
              ) {
                const routedCommand = baseText.trim()
                  ? `${config.prefix}ai ${baseText.trim()}`
                  : `${config.prefix}ai`;
                await this.commandHandler.handleCommand(
                  routedCommand,
                  baseJid,
                  baseUser,
                  this.sock!,
                  m,
                );
              }
            }
          }
        } catch (error) {
          log.error("Error handling message: ", error);
        }
      });

      this.sock.ev.on("groups.update", async ([event]) => {
        if (this.sock && event.id) {
          const metadata = await this.sock.groupMetadata(event.id);
          this.groupCache.set(event.id, metadata);
        }
      });

      this.sock.ev.on("group-participants.update", async (event) => {
        if (this.sock && event.id) {
          const metadata = await this.sock.groupMetadata(event.id);
          this.groupCache.set(event.id, metadata);
        }
      });

      this.sock.ev.on("call", (calls) => {
        const activeSock = this.sock;
        if (activeSock) {
          void handleIncomingCalls(activeSock, calls);
        }
      });
    } catch (error) {
      log.error("Error in start method:", error);
      this.reconnectAttempts++;
      const delay = this.reconnectAttempts <= MAX_RECONNECT_ATTEMPTS
        ? Math.min(
            RECONNECT_INTERVAL * Math.pow(1.5, this.reconnectAttempts - 1),
            60000,
          )
        : 60000;
      
      log.info(
        `Restarting after error (attempt ${
          this.reconnectAttempts
        }${this.reconnectAttempts <= MAX_RECONNECT_ATTEMPTS ? "/" + MAX_RECONNECT_ATTEMPTS : ""}) in ${Math.round(delay / 1000)}s...`,
      );
      setTimeout(() => this.start(), delay);
    }
  }

  private extractTextFromMessage(message: proto.IMessage | null | undefined): string {
    if (!message) return "";

    // Unwrap wrapper messages recursively
    if (message.viewOnceMessage?.message) {
      return this.extractTextFromMessage(message.viewOnceMessage.message);
    }
    if (message.viewOnceMessageV2?.message) {
      return this.extractTextFromMessage(message.viewOnceMessageV2.message);
    }
    if (message.viewOnceMessageV2Extension?.message) {
      return this.extractTextFromMessage(message.viewOnceMessageV2Extension.message);
    }
    if (message.ephemeralMessage?.message) {
      return this.extractTextFromMessage(message.ephemeralMessage.message);
    }
    if (message.documentWithCaptionMessage?.message) {
      return this.extractTextFromMessage(message.documentWithCaptionMessage.message);
    }

    return (
      message.conversation ||
      message.extendedTextMessage?.text ||
      message.imageMessage?.caption ||
      message.videoMessage?.caption ||
      message.documentMessage?.caption ||
      message.buttonsResponseMessage?.selectedButtonId ||
      message.listResponseMessage?.singleSelectReply?.selectedRowId ||
      message.templateButtonReplyMessage?.selectedId ||
      ""
    );
  }

  private unwrapMessage(
    message: proto.IMessage | null | undefined,
  ): proto.IMessage | null | undefined {
    if (!message) return message;
    if (message.viewOnceMessage?.message) {
      return this.unwrapMessage(message.viewOnceMessage.message);
    }
    if (message.viewOnceMessageV2?.message) {
      return this.unwrapMessage(message.viewOnceMessageV2.message);
    }
    if (message.viewOnceMessageV2Extension?.message) {
      return this.unwrapMessage(message.viewOnceMessageV2Extension.message);
    }
    if (message.ephemeralMessage?.message) {
      return this.unwrapMessage(message.ephemeralMessage.message);
    }
    if (message.documentWithCaptionMessage?.message) {
      return this.unwrapMessage(message.documentWithCaptionMessage.message);
    }
    return message;
  }

  private extractQuotedStanzaId(
    message: proto.IMessage | null | undefined,
  ): string | undefined {
    const inner = this.unwrapMessage(message);
    if (!inner) return undefined;
    return (
      inner.extendedTextMessage?.contextInfo?.stanzaId ||
      inner.imageMessage?.contextInfo?.stanzaId ||
      inner.videoMessage?.contextInfo?.stanzaId ||
      inner.documentMessage?.contextInfo?.stanzaId ||
      undefined
    );
  }

  private hasSupportedAIMedia(
    message: proto.IMessage | null | undefined,
  ): boolean {
    const inner = this.unwrapMessage(message);
    return Boolean(inner?.imageMessage || inner?.documentMessage);
  }

  private extractCommandFromMention(
    text: string,
    mentionIds: string[],
  ): string | null {
    const trimmedText = text.trim();
    if (!trimmedText) {
      return null;
    }

    for (const mentionId of mentionIds) {
      const leadingMentionPattern = new RegExp(`^@${mentionId}\\s*`, "i");
      if (leadingMentionPattern.test(trimmedText)) {
        const withoutMention = trimmedText
          .replace(leadingMentionPattern, "")
          .trim();
        return withoutMention || null;
      }
    }

    for (const mentionId of mentionIds) {
      const mentionPattern = new RegExp(`@${mentionId}\\s+(.+)`, "i");
      const match = trimmedText.match(mentionPattern);
      if (match?.[1]) {
        return match[1].trim();
      }
    }

    // Fallback for clients that store mention only in metadata (without visible @number in text).
    return trimmedText;
  }

  private cleanupSocket() {
    if (this.sock) {
      try {
        this.sock.end(new Error("Connection cleanup"));
      } catch (error) {
        log.warn("Error during socket cleanup:", error);
      }
      this.sock = null;
    }
  }

  private async resetAndLogout() {
    if (!this.authState) return;

    try {
      const { removeCreds, close } = this.authState;

      // End WebSocket connection if it exists
      this.cleanupSocket();

      // Clean up credentials
      await Promise.all([
        removeCreds().catch((err) =>
          log.error("Failed to remove credentials:", err),
        ),
        close().catch((err) =>
          log.error("Failed to close MongoDB connection:", err),
        ),
      ]);

      log.info("Logged out and reset connection state");

      // Reset connection state
      this.authState = null;
      this.reconnectAttempts = 0;
      this.mongoClient = null;

      // Optional: exit the process or restart with fresh state
      // process.exit(0);

      setTimeout(() => this.start(), 5000);
    } catch (error) {
      log.error("Error during logout:", error);
      await closeMongoClient();
      process.exit(1); // Force exit on critical error
    }
  }

  private async saveMessageToDb(m: proto.IWebMessageInfo) {
    if (!m.message || !m.key || !m.key.remoteJid || !m.key.id) return;
    const keyExtra = m.key as {
      participantAlt?: string;
      remoteJidAlt?: string;
    };
    const pushName = m.pushName?.trim() || undefined;
    if (pushName && !m.key.fromMe) {
      const senderIds = m.key.remoteJid.endsWith("@g.us")
        ? [m.key.participant, keyExtra.participantAlt]
        : [m.key.remoteJid, keyExtra.remoteJidAlt];
      rememberPushName(senderIds, pushName);
    }
    try {
      const activeClient = await getMongoClient();
      const dbName = process.env.NODE_ENV !== "production"
        ? `${BotConfig.sessionName}_dev`
        : BotConfig.sessionName;
      const db = activeClient.db(dbName);

      const fromMe = Boolean(m.key.fromMe);
      await db.collection("messages").updateOne(
        { remoteJid: m.key.remoteJid, id: m.key.id, fromMe },
        {
          $set: {
            message: m.message,
            fromMe,
            participant: m.key.participant || m.key.remoteJid,
            ...(pushName ? { pushName } : {}),
            timestamp: m.messageTimestamp,
            createdAt: new Date()
          }
        },
        { upsert: true }
      );
    } catch (error) {
      log.error("Failed to save message to database:", error);
    }
  }
}
