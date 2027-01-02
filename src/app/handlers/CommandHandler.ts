import { CommandInfo, CommandInterface } from "./CommandInterface.js";
import { DynamicCommand } from "./DynamicCommand.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { CommandUsageService } from "../../domain/services/CommandUsageService.js";
import { VIPService } from "../../domain/services/VIPService.js";
import {
  getCurrentConfig,
  log,
} from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { CooldownManager } from "./CooldownManager.js";
import {
  classifyCommandOutcome,
  createCommandCapture,
  type CapturedCommandMessage,
} from "../../shared/utils/commandCapture.js";
import {
  getUserRolesConsideringAlt,
  isAdminConsideringAlt,
} from "../../shared/utils/userRoles.js";
import { sendListMessage, sendReplyButtons } from "../../shared/utils/interactiveHelper.js";

export const HELP_QUICK_ACTIONS: Record<
  string,
  Array<{ id: string; text: string }>
> = {
  diskon: [
    { id: "cmd:diskon", text: "▶️ Jalankan !diskon" },
    { id: "cmd:diskon --text", text: "📝 Mode Teks" },
  ],
  gempa: [
    { id: "cmd:gempa", text: "▶️ Gempa Terbaru" },
    { id: "cmd:gempa jarak", text: "📍 Cek Jarak" },
    { id: "cmd:gempa dirasakan", text: "🫨 Dirasakan" },
  ],
  libur: [{ id: "cmd:libur", text: "▶️ Jalankan !libur" }],
  tix: [
    { id: "cmd:tix form", text: "📝 Form Cari Film" },
    { id: "cmd:tix dekat", text: "📍 Bioskop Terdekat" },
  ],
  remind: [
    { id: "cmd:remind form", text: "📝 Buat Reminder" },
    { id: "cmd:remind list", text: "📋 Daftar Reminder" },
  ],
  rpg: [
    { id: "cmd:rpg form", text: "📝 Setup Karakter" },
    { id: "cmd:rpg mulai", text: "⚔️ Mulai" },
    { id: "cmd:rpg status", text: "📊 Status" },
  ],
  rps: [
    { id: "cmd:rps start ai", text: "🤖 Main vs AI" },
    { id: "cmd:rps start multiplayer", text: "👥 Multiplayer" },
  ],
  hangman: [{ id: "cmd:hangman start", text: "▶️ Mulai Hangman" }],
  stickerpack: [
    { id: "cmd:stickerpack status", text: "📊 Status Pack" },
    { id: "cmd:stickerpack create", text: "📦 Buat Pack" },
  ],
  pdf: [
    { id: "cmd:pdf start", text: "📄 Mulai Sesi PDF" },
    { id: "cmd:pdf status", text: "📊 Status PDF" },
  ],
  downloader: [{ id: "cmd:dl form", text: "📝 Form Download" }],
  cekresi: [{ id: "cmd:cekresi form", text: "📝 Form Cek Resi" }],
  kurs: [{ id: "cmd:kurs form", text: "📝 Form Kurs" }],
  freegames: [
    { id: "cmd:freegames status", text: "📊 Status" },
    { id: "cmd:freegames now", text: "🎁 Cek Sekarang" },
  ],
  poll: [{ id: "cmd:poll tix", text: "🎬 Poll Film TIX" }],
  saham: [
    { id: "cmd:saham IHSG 1m", text: "📈 IHSG 1M" },
    { id: "cmd:saham BBCA 1m", text: "🏦 BBCA 1M" },
    { id: "cmd:saham BTC 1m", text: "🪙 BTC 1M" },
  ],
  wordcloud: [{ id: "cmd:wordcloud", text: "☁️ Buat WordCloud" }],
};
import { proto } from "baileys";
import os from "os";
import { getCommandRegistry } from "../../infrastructure/config/commandRegistry.js";
import type {
  CommandRegistry,
  RuntimeCommandInfo,
} from "../../domain/services/CommandRegistryService.js";

export function isInteractiveMenuOpener(command: string, args: string[]): boolean {
  const first = (args[0] ?? "").toLowerCase();
  switch (command) {
    case "downloader":
      return args.length === 0 || first === "form" || first === "pick" || first === "help";
    case "audiofx":
      return args.length === 0 || first === "help" || first === "list";
    case "cekresi":
      return args.length === 0 || first === "form";
    case "kurs":
      return args.length === 0 || first === "form";
    case "tix":
      return first === "form" || first === "dekat";
    case "remind":
      return first === "form" || first === "list";
    case "rpg":
      return (
        first === "form" ||
        first === "status" ||
        first === "tas" ||
        first === "peta" ||
        first === "jurnal"
      );
    case "pdf":
      return first === "start" || first === "status" || first === "cancel";
    case "stickerpack":
      return first === "create" || first === "status" || first === "cancel";
    case "rps":
      return first === "start" || first === "join";
    case "hangman":
      return first === "status" || first === "leave" || first === "stop";
    default:
      return false;
  }
}

export class CommandHandler {
  private registry: CommandRegistry | null = null;
  private readonly registryPromise: Promise<CommandRegistry>;
  private cooldownManager: CooldownManager = new CooldownManager();
  private initialized: boolean = false;
  private initializationPromise: Promise<void>;

  constructor(
    private sessionService: SessionService,
    private usageService?: CommandUsageService,
    options: {
      registry?: CommandRegistry;
      sessionCleanupIntervalMs?: number;
    } = {},
  ) {
    this.registryPromise = options.registry
      ? Promise.resolve(options.registry)
      : getCommandRegistry();

    const sessionCleanupIntervalMs =
      options.sessionCleanupIntervalMs ?? 1800000; // 30 minutes
    if (sessionCleanupIntervalMs > 0) {
      setInterval(
        () => this.sessionService.cleanupExpiredSessions(),
        sessionCleanupIntervalMs,
      );
    }

    this.initializationPromise = this.initialize();
  }

  async waitForInitialization(): Promise<void> {
    await this.initializationPromise;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  async isCommand(text: string): Promise<boolean> {
    if (!text) return false;

    const config = await getCurrentConfig();

    if (config.prefix && text.startsWith(config.prefix)) return true;

    for (const prefix of config.alternativePrefixes) {
      if (text.startsWith(prefix)) return true;
    }

    return false;
  }

  async handleCommand(
    text: string,
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
    options?: { bypassCooldown?: boolean },
  ): Promise<void> {
    try {
      // Ensure initialization is complete before processing commands
      if (!this.initialized) {
        await this.waitForInitialization();
      }

      const config = await getCurrentConfig();

      // Maintenance mode: allow only admins, considering alternate PN/LID IDs
      if (config.maintenanceMode) {
        const isAdmin = await this.isAdminConsideringAlt(user, msg);
        if (!isAdmin) {
          await sock.sendMessage(jid, {
            text: `${config.emoji.error} Bot sedang dalam mode _maintenance_. Silakan coba lagi nanti.`,
          });
          return;
        }
      }

      const { command, args } = await this.extractCommand(text);

      log.debug(
        `Handling command: ${command} with args: ${args.join(
          ", ",
        )} for ${user} ${jid.endsWith("@g.us") ? "in " + jid : ""}`,
      );

      // @ts-expect-error: Baileys typing for readMessages accepts WAMessageKey, but our proto key is compatible at runtime
      await sock.readMessages([msg.key]);
      await sock.sendPresenceUpdate("composing", jid);

      // Handle built-in commands
      if (command === "games") {
        await this.listGames(jid, sock);
        return;
      }

      if (command === "help") {
        await this.handleHelpCommand(args, jid, sock);
        return;
      }

      if (command === "stop") {
        await this.handleStopCommand(jid, user, sock);
        return;
      }

      if (command === "stats" && this.usageService) {
        await this.handleStatsCommand(jid, sock, user, args);
        return;
      }

      const commandInfo = this.getCommandInfo(command);
      if (commandInfo) {
        if (commandInfo.disabled) {
          const reason =
            commandInfo.disabledReason || "Tidak ada alasan yang diberikan.";
          await sock.sendMessage(jid, {
            text: `${config.emoji.error} Perintah *${commandInfo.name}* telah dinonaktifkan. Alasan: ${reason}`,
          });
          return;
        }

        const vipBypassCooldown = commandInfo.vipBypassCooldown === true;
        const isVIP = commandInfo.vipOnly || (commandInfo.cooldown && vipBypassCooldown)
          ? await this.hasActiveVIP(user)
          : false;
        const denial = await this.getPermissionDenial(commandInfo, user, msg, isVIP);
        if (denial) {
          const reason = denial === "vip"
            ? "Perintah ini hanya untuk VIP members! 👑\n\nGunakan !vip info untuk mengetahui cara mendapatkan VIP."
            : "Kamu tidak memiliki izin untuk menggunakan perintah ini.";
          await sock.sendMessage(jid, { text: `${config.emoji.error} ${reason}` });
          return;
        }

        const actualCommand = commandInfo.name;

        // Cooldown check - VIP users bypass cooldown only if explicitly enabled
        const shouldCheckCooldown =
          !options?.bypassCooldown &&
          !isInteractiveMenuOpener(actualCommand, args) &&
          commandInfo.cooldown &&
          !(isVIP && vipBypassCooldown);

        if (shouldCheckCooldown) {
          const cooldownTime = commandInfo.cooldown!;
          const maxUses = commandInfo.maxUses || 1;

          if (
            this.cooldownManager.isOnCooldown(
              user,
              actualCommand,
              cooldownTime,
              maxUses,
            )
          ) {
            const remainingTime = this.cooldownManager.getRemainingCooldown(
              user,
              actualCommand,
              cooldownTime,
            );

            await sock.sendMessage(jid, {
              text: `${config.emoji.error} Kamu terlalu cepat menggunakan perintah ini. Coba lagi dalam ${remainingTime} detik.`,
            });
            return;
          }
        }

        // Increment usage stats if service is available
        if (this.usageService) {
          await this.usageService.increment(commandInfo.name, user);
        }

        if (commandInfo.category === "game") {
          await this.handleGameCommand(
            actualCommand,
            args,
            jid,
            user,
            sock,
            msg,
          );
        } else if (commandInfo.category === "general") {
          await this.handleGeneralCommand(
            actualCommand,
            args,
            jid,
            user,
            sock,
            msg,
          );
        } else if (commandInfo.category === "admin") {
          await this.handleAdminCommand(
            actualCommand,
            args,
            jid,
            user,
            sock,
            msg,
          );
        } else {
          await this.handleUtilityCommand(
            actualCommand,
            args,
            jid,
            user,
            sock,
            msg,
          );
        }
      } else {
        await sock.sendMessage(jid, {
          text: config.unknownCommandResponse.replace(
            "{prefix}",
            config.prefix,
          ),
        });
      }
      await sock.sendPresenceUpdate("available", jid);
    } catch (error) {
      log.error(`Error handling command: ${error}`);
      const config = await getCurrentConfig();
      await sock.sendMessage(jid, {
        text: config.messages.commandError,
      });
      await sock.sendPresenceUpdate("available", jid);
    }
  }

  // Methods for AI command access
  getAllCommands(): CommandInfo[] {
    return this.registry?.listSync() ?? [];
  }

  getCommandsByCategory(category: CommandInfo["category"]): CommandInfo[] {
    return (this.registry?.listSync() ?? []).filter(
      (cmd) => cmd.category === category,
    );
  }

  getCommandByName(name: string): CommandInfo | undefined {
    return this.getCommandInfo(name);
  }

  isCommandAvailable(name: string): boolean {
    const info = this.getCommandInfo(name);
    return info !== undefined && !info.disabled;
  }

  async canUserExecuteCommand(
    name: string,
    user: string,
    msg?: proto.IWebMessageInfo,
  ): Promise<boolean> {
    const info = this.getCommandInfo(name);
    if (!info || info.disabled) return false;

    return !(await this.getPermissionDenial(info, user, msg));
  }

  async executeCommandForAI(
    commandName: string,
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    output?: CapturedCommandMessage[];
  }> {
    try {
      const info = this.getCommandInfo(commandName);
      if (!info) {
        return { success: false, error: `Command '${commandName}' not found` };
      }

      if (info.disabled) {
        return {
          success: false,
          error: `Command '${commandName}' is disabled`,
        };
      }

      // Check permissions
      if (await this.getPermissionDenial(info, user, msg)) {
        return {
          success: false,
          error: `You don't have permission to use '${commandName}'`,
        };
      }

      // Check cooldown
      if (info.cooldown) {
        const cooldownTime = info.cooldown;
        const maxUses = info.maxUses || 1;

        if (
          this.cooldownManager.isOnCooldown(
            user,
            commandName,
            cooldownTime,
            maxUses,
          )
        ) {
          const remainingTime = this.cooldownManager.getRemainingCooldown(
            user,
            commandName,
            cooldownTime,
          );
          return {
            success: false,
            error: `Command on cooldown. Try again in ${remainingTime} seconds`,
          };
        }
      }

      // Safety check for restricted commands
      const restrictedCommands = ["config", "register", "addvpn"];
      if (restrictedCommands.includes(commandName.toLowerCase())) {
        return {
          success: false,
          error: `Command '${commandName}' cannot be executed by AI for security reasons`,
        };
      }

      // Safety check for game commands
      const existingSession = await this.sessionService.getSession(jid, user);
      if (existingSession) {
        return {
          success: false,
          error: `Cannot start ${commandName} - another game (${existingSession.game}) is already running`,
        };
      }

      // Increment usage stats
      if (this.usageService) {
        await this.usageService.increment(info.name, user);
      }

      // Execute the command. The socket is proxied so the AI can see the
      // messages the command sends (and whether it reported a failure) instead
      // of assuming success just because no exception was thrown.
      const capture = createCommandCapture(sock);
      const commandInstance = this.getCommandInstance(commandName);
      await commandInstance.handleCommand(
        args,
        jid,
        user,
        capture.socket,
        this.sessionService,
        msg,
      );

      const outcome = classifyCommandOutcome(capture.messages);
      if (!outcome.success) {
        log.warn(
          `Command '${commandName}' reported a handled failure: ${outcome.error}`,
        );
        return {
          success: false,
          error: outcome.error ?? `Command '${commandName}' failed`,
          output: capture.messages,
        };
      }

      return {
        success: true,
        message: `Command '${commandName}' executed successfully`,
        output: capture.messages,
      };
    } catch (error) {
      log.error(`Error executing command '${commandName}' for AI:`, error);
      return {
        success: false,
        error: `Failed to execute command: ${error instanceof Error ? error.message : "Unknown error"}`,
      };
    }
  }

  private async initialize(): Promise<void> {
    const registry = await this.registryPromise;
    this.registry = registry;
    await registry.initialize();
    this.initialized = true;
    log.info(`Successfully registered ${this.getAllCommands().length} commands`);
  }

  private getCommandInfo(command: string): RuntimeCommandInfo | undefined {
    return this.registry?.getSync(command.toLowerCase());
  }

  private getCommandInstance(command: string): CommandInterface {
    const info = this.getCommandInfo(command);
    if (!info) {
      throw new Error(`Command not found: ${command}`);
    }

    if (info.customDefinition) {
      return new DynamicCommand(info.customDefinition);
    }

    if (!info.commandClass) {
      throw new Error(`Command '${command}' has no command class registered`);
    }

    return new info.commandClass();
  }

  private async extractCommand(
    text: string,
  ): Promise<{ command: string; args: string[] }> {
    const config = await getCurrentConfig();
    let usedPrefix = config.prefix;
    for (const prefix of [config.prefix, ...config.alternativePrefixes]) {
      if (text.startsWith(prefix)) {
        usedPrefix = prefix;
        break;
      }
    }

    const commandText = text.slice(usedPrefix.length).trim();
    if (!commandText) {
      return { command: "", args: [] };
    }

    const [command, ...args] = commandText.split(/\s+/);
    return { command: command.toLowerCase(), args };
  }

  // Resolve effective IDs for a user considering LID<->PN alt fields in the message key
  private async isAdminConsideringAlt(
    user: string,
    msg: proto.IWebMessageInfo,
  ): Promise<boolean> {
    return isAdminConsideringAlt(user, msg);
  }

  private async hasActiveVIP(user: string): Promise<boolean> {
    return (await VIPService.getInstance()).isVIP(user);
  }

  private async getPermissionDenial(
    info: CommandInfo,
    user: string,
    msg?: proto.IWebMessageInfo,
    isVIP?: boolean,
  ): Promise<"vip" | "role" | undefined> {
    const needsVIP = info.vipOnly && !(isVIP ?? await this.hasActiveVIP(user));
    const requiredRoles = info.requiredRoles ?? [];
    if (!needsVIP && requiredRoles.length === 0) return;

    const roles = await getUserRolesConsideringAlt(user, msg);
    if (needsVIP && !roles.includes("admin")) return "vip";
    if (requiredRoles.length > 0 && !requiredRoles.some((role) => roles.includes(role))) {
      return "role";
    }
  }

  private async handleGameCommand(
    command: string,
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ) {
    const commandInstance = this.getCommandInstance(command);
    const existingSession = await this.sessionService.getSession(jid, user);
    const config = await getCurrentConfig();

    if (existingSession && existingSession.game !== command) {
      // Special case: Allow RPS commands if the session is an RPS multiplayer link
      if (command === "rps" && existingSession.game === "rps_link") {
        // This is fine - let the RPS game handle its link sessions
      } else {
        await sock.sendMessage(jid, {
          text: config.messages.gameInProgress
            .replace("{game}", existingSession.game)
            .replace("{prefix}", config.prefix),
        });
        return;
      }
    }

    await commandInstance.handleCommand(
      args,
      jid,
      user,
      sock,
      this.sessionService,
      msg,
    );
  }

  private async handleGeneralCommand(
    command: string,
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ) {
    const commandInstance = this.getCommandInstance(command);
    await commandInstance.handleCommand(
      args,
      jid,
      user,
      sock,
      this.sessionService,
      msg,
    );
  }

  private async handleAdminCommand(
    command: string,
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ) {
    const config = await getCurrentConfig();

    if (!config.admins.includes(user)) {
      await sock.sendMessage(jid, {
        text: `${config.emoji.error} Kamu tidak memiliki izin untuk menggunakan perintah admin ini.`,
      });
      return;
    }
    const commandInstance = this.getCommandInstance(command);
    await commandInstance.handleCommand(
      args,
      jid,
      user,
      sock,
      this.sessionService,
      msg,
    );
  }

  private async handleUtilityCommand(
    command: string,
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ) {
    const commandInstance = this.getCommandInstance(command);
    await commandInstance.handleCommand(
      args,
      jid,
      user,
      sock,
      this.sessionService,
      msg,
    );
  }

  private async listGames(jid: string, sock: WebSocketInfo) {
    const gameCommands = (this.registry?.listSync() ?? []).filter(
      (cmd) => cmd.category === "game",
    );

    const config = await getCurrentConfig();

    const gameList = gameCommands
      .map((game) => {
        let aliasText = "";
        if (game.aliases && game.aliases.length > 0) {
          aliasText = ` (alias: ${game.aliases.map((a) => `*${config.prefix}${a}*`).join(", ")})`;
        }

        return `• *${config.prefix}${game.name}*${aliasText} - ${game.description}`;
      })
      .join("\n");

    await sock.sendMessage(jid, {
      text: `${config.emoji.games} Daftar Game yang Tersedia:\n${gameList}\n\nGunakan ${config.prefix}<nama game> start untuk memulai, atau ${config.prefix}help <nama game> untuk bantuan.`,
    });
  }

  private async handleStopCommand(
    jid: string,
    user: string,
    sock: WebSocketInfo,
  ) {
    const session = await this.sessionService.getSession(jid, user);
    const config = await getCurrentConfig();

    if (session) {
      await this.sessionService.clearSession(jid, user);
      await sock.sendMessage(jid, {
        text: config.messages.gameStopped.replace("{game}", session.game),
      });
    } else {
      await sock.sendMessage(jid, {
        text: config.messages.noGameRunning,
      });
    }
  }

  private async handleHelpCommand(
    args: string[],
    jid: string,
    sock: WebSocketInfo,
  ) {
    const config = await getCurrentConfig();

    if (args.length === 0) {
      const gameCommands: string[] = [];
      const generalCommands: string[] = [];
      const adminCommands: string[] = [];
      const utilityCommands: string[] = [];

      for (const info of this.registry?.listSync() ?? []) {
        const statusSuffix = info.disabled ? " (nonaktif)" : "";
        const commandText = `*${config.prefix}${info.name}* - ${info.description}${statusSuffix}`;

        switch (info.category) {
          case "game":
            gameCommands.push(commandText);
            break;
          case "general":
            generalCommands.push(commandText);
            break;
          case "admin":
            adminCommands.push(commandText);
            break;
          case "utility":
            utilityCommands.push(commandText);
            break;
        }
      }

      let helpText = `${config.emoji.help} *Bantuan ${config.name} Bot*\n\n`;

      helpText += `*Perintah Inti:*\n`;
      helpText += `*${config.prefix}games* - Melihat daftar game yang tersedia\n`;
      helpText += `*${config.prefix}help [command]* - Menampilkan bantuan untuk command tertentu\n`;
      helpText += `*${config.prefix}stop* - Menghentikan game yang sedang berjalan\n\n`;

      if (gameCommands.length > 0) {
        helpText += `*${config.emoji.games} Game:*\n${gameCommands.join("\n")}\n\n`;
      }

      if (generalCommands.length > 0) {
        helpText += `*${config.emoji.info} Umum:*\n${generalCommands.join("\n")}\n\n`;
      }

      if (adminCommands.length > 0) {
        helpText += `*Admin:*\n${adminCommands.join("\n")}\n\n`;
      }

      if (utilityCommands.length > 0) {
        helpText += `*Utilitas:*\n${utilityCommands.join("\n")}\n\n`;
      }

      helpText += `Gunakan ${config.prefix}help [nama perintah] untuk informasi lebih detail.`;

      const allEntries = this.registry?.listSync() ?? [];
      const toRows = (cat: CommandInfo["category"]) =>
        allEntries
          .filter((info) => info.category === cat)
          .slice(0, 10)
          .map((info) => ({
            id: `cmd:help ${info.name}`,
            title: `${config.prefix}${info.name}`,
            description: info.description,
          }));

      await sendListMessage(sock, jid, {
        body: helpText,
        footer: `Total ${allEntries.length} perintah • Tap menu untuk detail`,
        buttonText: "Buka Daftar Menu",
        sections: [
          { title: "Game", rows: toRows("game") },
          { title: "Umum", rows: toRows("general") },
          { title: "Utilitas", rows: toRows("utility") },
          { title: "Admin", rows: toRows("admin") },
        ],
        fallbackText: helpText,
      });
      return;
    }

    const commandName = args[0].toLowerCase();
    const commandInfo = this.getCommandInfo(commandName);

    if (!commandInfo) {
      await sock.sendMessage(jid, {
        text: `Perintah *${config.prefix}${args[0]}* tidak ditemukan.\nGunakan ${config.prefix}help untuk melihat daftar perintah yang tersedia.`,
      });
      return;
    }

    let aliasText = "";
    if (commandInfo.aliases && commandInfo.aliases.length > 0) {
      aliasText = `\n*Alias:* ${commandInfo.aliases.map((a) => config.prefix + a).join(", ")}`;
    }

    let helpText =
      `*${config.prefix}${commandInfo.name}*${aliasText}\n` +
      `*Deskripsi:* ${commandInfo.description}\n\n`;

    if (commandInfo.helpText) {
      helpText += commandInfo.helpText;
    }

    const quickActions = !commandInfo.disabled
      ? HELP_QUICK_ACTIONS[commandInfo.name]
      : undefined;
    if (quickActions && quickActions.length > 0) {
      await sendReplyButtons(sock, jid, {
        body: helpText,
        footer: "Aksi cepat • Tap tombol di bawah",
        buttons: quickActions,
        fallbackText: helpText,
      });
      return;
    }

    await sock.sendMessage(jid, { text: helpText });
  }

  private async handleStatsCommand(
    jid: string,
    sock: WebSocketInfo,
    user: string,
    args: string[],
  ) {
    if (!this.usageService) {
      await sock.sendMessage(jid, { text: "Statistik tidak tersedia." });
      return;
    }
    let statsText: string;
    if (args.length > 0) {
      // Show stats for a specific command
      const command = args[0].toLowerCase();
      const stats = await this.usageService.getCommandStats(command);
      if (stats.length === 0) {
        statsText = `Belum ada statistik untuk perintah *${command}*.`;
      } else {
        statsText =
          `Statistik penggunaan *${command}*:\n` +
          stats
            .map(
              (s, i) =>
                `${i + 1}. ${s.user}: ${s.count}x (terakhir: ${s.lastUsed.toLocaleString()})`,
            )
            .join("\n");
      }
    } else {
      // Show global stats
      const allStats = await this.usageService.getAllStats();
      if (allStats.length === 0) {
        statsText = "Belum ada statistik penggunaan perintah.";
      } else {
        // Aggregate by command
        const byCommand: Record<string, number> = {};
        for (const s of allStats) {
          byCommand[s.command] = (byCommand[s.command] || 0) + s.count;
        }

        const uptimeSeconds = os.uptime();
        const days = Math.floor(uptimeSeconds / 86400);
        const hours = Math.floor((uptimeSeconds % 86400) / 3600);
        const minutes = Math.floor((uptimeSeconds % 3600) / 60);

        let uptimeFormatted = [
          days > 0 ? `${days} hari` : "",
          hours > 0 ? `${hours} jam` : "",
          minutes > 0 ? `${minutes} menit` : `${uptimeSeconds % 60} detik`,
        ]
          .filter(Boolean)
          .join(" ");

        const systemStats = `System Stats:
*Hostname*  : ${os.hostname()}
*Platform*  : ${os.platform()}
*Uptime*    : ${uptimeFormatted}
*CPU Model* : ${os.cpus()[0].model}
*CPU Cores* : ${os.cpus().length}
*Memory*    : ${(os.freemem() / 1024 / 1024).toFixed(2)}/${(os.totalmem() / 1024 / 1024).toFixed(2)} MB
*Load Avg*  : ${os
          .loadavg()
          .map((n) => n.toFixed(2))
          .join(", ")}
`;

        statsText =
          systemStats +
          "Statistik penggunaan perintah:\n" +
          Object.entries(byCommand)
            .map(([cmd, count], i) => `${i + 1}. *${cmd}*: ${count}x`)
            .join("\n");
      }
    }
    await sock.sendMessage(jid, { text: statsText });
  }
}
