import { generateText } from "ai";
import { clearSources } from "../../shared/utils/readingSources.js";
import { Collection } from "mongodb";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import {
  getActiveMongoClient,
  getMongoClient,
} from "../../infrastructure/config/mongo.js";
import { AIProviderRouterService } from "./AIProviderRouterService.js";

export interface AIMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  timestamp: number;
  tool_call_id?: string; // Optional ID for tool calls
}

export interface AIConversationSession {
  userId: string; // Session key (scoped as `${jid}:${user}` for chat isolation)
  messages: AIMessage[];
  summary?: string;
  lastActivity: number;
  createdAt: number;
  expiresAt: number;
}

export function buildConversationSessionKey(
  jid: string,
  user: string,
): string {
  return `${jid}:${user}`;
}

function toEpochMs(value: number | Date | undefined): number {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  return 0;
}

export class AIConversationService {
  private static instance: AIConversationService | null = null;
  private static readonly SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes
  private static readonly SUMMARIZE_TRIGGER_MESSAGES = 24;
  private static readonly KEEP_RECENT_MESSAGES = 12;

  private sessions: Map<string, AIConversationSession> = new Map();
  private summarizingKeys: Set<string> = new Set();
  private initialized: boolean = false;
  private cleanupInterval: NodeJS.Timeout | null = null;

  private get conversationCollection(): Collection | null {
    try {
      const client = getActiveMongoClient();
      const dbName =
        process.env.NODE_ENV === "production"
          ? BotConfig.sessionName
          : `${BotConfig.sessionName}_dev`;
      return client.db(dbName).collection("ai_conversations");
    } catch {
      return null;
    }
  }

  private constructor() {
    this.initialize();
  }

  static getInstance(): AIConversationService {
    if (!AIConversationService.instance) {
      AIConversationService.instance = new AIConversationService();
    }
    return AIConversationService.instance;
  }

  static async destroyInstance(): Promise<void> {
    if (AIConversationService.instance) {
      AIConversationService.instance.destroy();
      AIConversationService.instance = null;
    }
  }

  async createSession(sessionKey: string): Promise<AIConversationSession> {
    const now = Date.now();
    const session: AIConversationSession = {
      userId: sessionKey,
      messages: [],
      lastActivity: now,
      createdAt: now,
      expiresAt: now + AIConversationService.SESSION_TIMEOUT,
    };

    this.sessions.set(sessionKey, session);
    await this.persistSession(session);
    return session;
  }

  async getSession(sessionKey: string): Promise<AIConversationSession | null> {
    const session = this.sessions.get(sessionKey);
    if (!session) return null;

    const now = Date.now();
    if (session.expiresAt < now) {
      await this.endSession(sessionKey);
      return null;
    }

    return session;
  }

  async addMessage(
    sessionKey: string,
    role: AIMessage["role"],
    content: string,
    tool_call_id?: string,
  ): Promise<void> {
    let session = await this.getSession(sessionKey);
    if (!session) {
      session = await this.createSession(sessionKey);
    }

    const now = Date.now();
    const message: AIMessage = {
      role,
      content,
      timestamp: now,
      tool_call_id,
    };

    session.messages.push(message);
    session.lastActivity = now;
    session.expiresAt = now + AIConversationService.SESSION_TIMEOUT;

    await this.persistSession(session);

    if (
      role === "assistant" &&
      session.messages.length > AIConversationService.SUMMARIZE_TRIGGER_MESSAGES
    ) {
      void this.summarizeOlderMessages(sessionKey);
    }
  }

  async endSession(sessionKey: string): Promise<boolean> {
    clearSources(sessionKey);
    const hadSession = this.sessions.has(sessionKey);
    this.sessions.delete(sessionKey);
    this.summarizingKeys.delete(sessionKey);

    if (await this.ensureInitialized()) {
      try {
        await this.conversationCollection!.deleteOne({ userId: sessionKey });
      } catch (error) {
        log.error("Error deleting AI conversation session from DB:", error);
      }
    }

    return hadSession;
  }

  async getConversationHistory(sessionKey: string): Promise<AIMessage[]> {
    const session = await this.getSession(sessionKey);
    return session ? session.messages : [];
  }

  async getConversationContext(sessionKey: string): Promise<{
    messages: AIMessage[];
    summary?: string;
  }> {
    const session = await this.getSession(sessionKey);
    if (!session) return { messages: [] };
    return {
      messages: [...session.messages],
      summary: session.summary,
    };
  }

  hasActiveSession(sessionKey: string): boolean {
    const session = this.sessions.get(sessionKey);
    if (!session) return false;
    return session.expiresAt > Date.now();
  }

  getSessionInfo(sessionKey: string): {
    hasSession: boolean;
    messageCount: number;
    timeRemaining: number;
    hasSummary: boolean;
  } {
    const session = this.sessions.get(sessionKey);
    if (!session) {
      return {
        hasSession: false,
        messageCount: 0,
        timeRemaining: 0,
        hasSummary: false,
      };
    }

    const timeRemaining = Math.max(0, session.expiresAt - Date.now());
    return {
      hasSession: timeRemaining > 0,
      messageCount: session.messages.length,
      timeRemaining,
      hasSummary: Boolean(session.summary),
    };
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  private async summarizeOlderMessages(sessionKey: string): Promise<void> {
    if (this.summarizingKeys.has(sessionKey)) return;

    const session = this.sessions.get(sessionKey);
    if (
      !session ||
      session.messages.length <= AIConversationService.SUMMARIZE_TRIGGER_MESSAGES
    ) {
      return;
    }

    const cutCount =
      session.messages.length - AIConversationService.KEEP_RECENT_MESSAGES;
    if (cutCount <= 0) return;

    const olderMessages = session.messages.slice(0, cutCount);
    const previousSummary = session.summary;
    this.summarizingKeys.add(sessionKey);

    try {
      const route = AIProviderRouterService.getInstance().getRoutedModel();
      const transcript = olderMessages
        .filter((m) => m.role !== "tool" && m.content.trim())
        .map(
          (m) =>
            `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 600)}`,
        )
        .join("\n");

      if (!transcript) return;

      const promptParts: string[] = [];
      if (previousSummary) {
        promptParts.push(`Ringkasan sebelumnya:\n${previousSummary}`);
      }
      promptParts.push(`Percakapan tambahan yang perlu diringkas:\n${transcript}`);

      const result = await generateText({
        model: route.model,
        instructions:
          "Ringkas riwayat percakapan ini secara padat dalam Bahasa Indonesia (maksimal 6 poin singkat). " +
          "Pertahankan topik utama, keputusan penting, preferensi/fakta user, dan tugas yang belum selesai. " +
          "Buang basa-basi dan detail yang sudah tidak relevan.",
        prompt: promptParts.join("\n\n"),
        temperature: 0.2,
        maxOutputTokens: 320,
        abortSignal: AbortSignal.timeout(20_000),
      });

      const summary = result.text?.trim();
      const currentSession = this.sessions.get(sessionKey);
      if (!summary || !currentSession) return;

      // Drop only the exact prefix we summarized, keeping any new messages added while summarizing.
      currentSession.summary = summary;
      currentSession.messages = currentSession.messages.slice(cutCount);
      await this.persistSession(currentSession);
      log.info(
        `Auto-summarized ${cutCount} older AI messages for session ${sessionKey}`,
      );
    } catch (error) {
      log.debug(
        `Background AI conversation summarization skipped for ${sessionKey}:`,
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      this.summarizingKeys.delete(sessionKey);
    }
  }

  private async persistSession(session: AIConversationSession): Promise<void> {
    if (!(await this.ensureInitialized())) return;
    try {
      await this.conversationCollection!.replaceOne(
        { userId: session.userId },
        { ...session, expiresAt: new Date(session.expiresAt) },
        { upsert: true },
      );
    } catch (error) {
      log.error("Error saving AI conversation session to DB:", error);
    }
  }

  private async initialize(): Promise<void> {
    try {
      await getMongoClient();
      const coll = this.conversationCollection;
      if (coll) {
        await coll.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      }

      await this.loadSessionsFromDB();
      this.startCleanupInterval();
      this.initialized = true;
      log.info("AIConversationService initialized with MongoDB");
    } catch (error) {
      log.error("Failed to initialize MongoDB for AI conversations:", error);
      this.initialized = true;
    }
  }

  private async ensureInitialized(): Promise<boolean> {
    if (!this.initialized) {
      let attempts = 0;
      while (!this.initialized && attempts < 5) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        attempts++;
      }
    }
    return this.conversationCollection !== null;
  }

  private async loadSessionsFromDB(): Promise<void> {
    if (!this.conversationCollection) return;

    try {
      const now = Date.now();
      const activeSessions = await this.conversationCollection
        .find({ expiresAt: { $gt: new Date(now) } })
        .toArray();

      for (const session of activeSessions) {
        const expiresAt = toEpochMs(session.expiresAt);
        if (expiresAt <= now) continue;

        this.sessions.set(session.userId, {
          userId: session.userId,
          messages: Array.isArray(session.messages) ? session.messages : [],
          summary: typeof session.summary === "string" ? session.summary : undefined,
          lastActivity: toEpochMs(session.lastActivity) || now,
          createdAt: toEpochMs(session.createdAt) || now,
          expiresAt,
        });
      }

      log.info(
        `Loaded ${activeSessions.length} active AI conversation sessions`,
      );
    } catch (error) {
      log.error("Error loading AI conversation sessions from DB:", error);
    }
  }

  private startCleanupInterval(): void {
    this.cleanupInterval = setInterval(
      () => {
        this.cleanupExpiredSessions();
      },
      5 * 60 * 1000,
    );
  }

  private cleanupExpiredSessions(): void {
    const now = Date.now();
    const expiredSessions: string[] = [];

    for (const [sessionKey, session] of this.sessions.entries()) {
      if (session.expiresAt < now) {
        expiredSessions.push(sessionKey);
      }
    }

    for (const sessionKey of expiredSessions) {
      clearSources(sessionKey);
      this.sessions.delete(sessionKey);
    }

    if (expiredSessions.length > 0) {
      log.info(
        `Cleaned up ${expiredSessions.length} expired AI conversation sessions`,
      );
    }
  }
}
