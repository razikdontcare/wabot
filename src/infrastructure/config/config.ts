import { config } from "dotenv";
import { Logger } from "../../shared/logger/logger.js";
import { BotConfigService } from "../../domain/services/BotConfigService.js";
import { getMongoClient } from "./mongo.js";

config(); // Load environment variables from .env file

// Define all possible roles here
export type UserRole = "admin" | "moderator" | "vip";

export const SUMOPOD_DEFAULT_BASE_URL = "https://ai.sumopod.com/v1";

export const AI_MODELS = {
  glm: "glm-5.3-flash",
  deepseek: "deepseek-v4.1-flash-1017:tencent",
  gpt: "gpt-6-luna",
  hy4: "hy4-flash",
  qwen: "qwen3.8-flash",
  claude: "claude-haiku-5-5",
  minimax: "MiniMax-M3.1-Flash"
} as const;

export type AIModelKey = keyof typeof AI_MODELS;
export type AIModelId = (typeof AI_MODELS)[AIModelKey];
export const AI_MODEL_KEYS = Object.keys(AI_MODELS) as AIModelKey[];
export const DEFAULT_AI_MODEL_KEY: AIModelKey = "glm";

export function resolveAIModelKey(raw?: string | null): AIModelKey | null {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return null;

  for (const [key, modelId] of Object.entries(AI_MODELS) as [
    AIModelKey,
    AIModelId,
  ][]) {
    if (
      normalized === key.toLowerCase() ||
      normalized === modelId.toLowerCase()
    ) {
      return key;
    }
  }

  return null;
}

export function normalizeOpenAICompatibleBaseUrl(raw?: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return SUMOPOD_DEFAULT_BASE_URL;

  try {
    const parsed = new URL(trimmed);
    const cleanedPath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = cleanedPath === "" ? "/v1" : cleanedPath;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

// Default configuration - sensitive data remains in environment variables
export const BotConfig = {
  // Pengaturan Prefix
  prefix: "!",
  alternativePrefixes: ["/"],
  allowMentionPrefix: true, // Aktifkan untuk mengizinkan prefix mention hanya untuk perintah AI ("@bot ..." memicu perintah ai)

  // Pengaturan Umum
  name: "Nexa AI",
  maxSessions: 5, // Maksimal session per user
  sessionTimeout: 3600000, // Waktu timeout session dalam milidetik (1 jam)
  sessionName: "meowbot", // Nama session untuk penyimpanan (hindari spasi dan karakter khusus)
  allowFromMe: false, // Izinkan bot untuk handle command dari dirinya sendiri
  disableWarning: false, // Nonaktifkan peringatan ke pengguna saat penggunaan command

  // Pengaturan Game
  defaultGameHelp: "Ketikan {prefix}games untuk melihat daftar game.",
  unknownCommandResponse:
    "Perintah tidak dikenali. Ketik {prefix}games untuk bantuan.",

  // Pengaturan UI
  emoji: {
    games: "🎮",
    help: "📋",
    error: "❌",
    success: "✅",
    info: "ℹ️",
    hangman: "👻",
    rps: "✂️",
  },

  // Pengaturan API (tetap di environment variables untuk keamanan)
  sumopodApiKey: process.env.SUMOPOD_API_KEY || "", // Kunci API untuk Sumopod AI (OpenAI-compatible)
  sumopodBaseUrl: normalizeOpenAICompatibleBaseUrl(process.env.SUMOPOD_BASE_URL),
  tavilyApiKey: process.env.TAVILY_API_KEY || "", // Kunci API untuk Tavily AI
  exaApiKey: process.env.EXA_API_KEY || "", // Kunci API untuk Exa AI
  saucenaoApiKey: process.env.SAUCENAO_API_KEY || "", // Opsional: kunci API SauceNAO untuk !sauce

  // Pengaturan AI Model Routing (Sumopod OpenAI-compatible)
  aiDefaultModel:
    resolveAIModelKey(process.env.AI_MODEL) ?? DEFAULT_AI_MODEL_KEY,

  // Pesan respons
  messages: {
    sessionTimeout: "Game telah berakhir karena tidak ada aktivitas.",
    gameInProgress:
      "Kamu sedang dalam game {game}. Akhiri dulu dengan {prefix}stop.",
    gameNotFound:
      "Game tidak ditemukan. Ketik {prefix}games untuk melihat daftar game.",
    gameStopped: "Game {game} telah dihentikan.",
    noGameRunning: "Tidak ada game yang sedang berjalan.",
    commandError: "Terjadi error saat memproses perintah. Silahkan coba lagi.",
  },

  // Admins: List of WhatsApp JIDs allowed to use admin commands
  admins: [] as string[],
  moderators: [] as string[],
  vips: [] as string[],
  maintenanceMode: false,
};

// Singleton instance for dynamic configuration
let configService: BotConfigService | null = null;

/**
 * Get the BotConfigService instance (singleton)
 */
export async function getBotConfigService(): Promise<BotConfigService> {
  if (!configService) {
    const mongoClient = await getMongoClient();
    configService = new BotConfigService(mongoClient);
  }
  return configService;
}

/**
 * Get current bot configuration (merged from database + environment)
 */
export async function getCurrentConfig(): Promise<typeof BotConfig> {
  try {
    const service = await getBotConfigService();
    return await service.getMergedConfig();
  } catch (error) {
    log.error("Error getting current config, using defaults:", error);
    return BotConfig;
  }
}

/**
 * Get user roles from current configuration
 */
export async function getUserRoles(userJid: string): Promise<UserRole[]> {
  try {
    const config = await getCurrentConfig();
    const roles: UserRole[] = [];
    if (config.admins.includes(userJid)) roles.push("admin");
    if (config.moderators.includes(userJid)) roles.push("moderator");
    if (config.vips.includes(userJid)) roles.push("vip");
    return roles;
  } catch (error) {
    log.error("Error getting user roles:", error);
    // Fallback to default config
    const roles: UserRole[] = [];
    if (BotConfig.admins.includes(userJid)) roles.push("admin");
    if (BotConfig.moderators.includes(userJid)) roles.push("moderator");
    if (BotConfig.vips.includes(userJid)) roles.push("vip");
    return roles;
  }
}

/**
 * Synchronous version for backward compatibility (uses cached config)
 */
export function getUserRolesSync(userJid: string): UserRole[] {
  const roles: UserRole[] = [];
  if (BotConfig.admins.includes(userJid)) roles.push("admin");
  if (BotConfig.moderators.includes(userJid)) roles.push("moderator");
  if (BotConfig.vips.includes(userJid)) roles.push("vip");
  return roles;
}

export const log = new Logger({
  level: "debug",
  displayTimestamp: true,
  displayLevel: true,
});
