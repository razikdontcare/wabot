import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import { getMongoClient } from "../../infrastructure/config/mongo.js";
import { GroupSettingService } from "../../domain/services/GroupSettingService.js";
import { isGroupAdminOrBotAdmin } from "../../shared/utils/mediaHelper.js";
import {
  downloadShakemapBuffer,
  fetchFeltGempaList,
  fetchLatestGempa,
  fetchRecentGempaList,
  formatGempaDetail,
  formatGempaList,
} from "../../domain/services/GempaService.js";
import {
  extractLocationFromMessage,
  registerLocationCallback,
  requestUserLocation,
} from "../handlers/locationReplies.js";
import { parseCoordinateString } from "../../shared/utils/geoHelper.js";

export async function handleGempaDistanceForCoords(
  sock: WebSocketInfo,
  jid: string,
  coords: { lat: number; lon: number },
): Promise<void> {
  const latest = await fetchLatestGempa();
  const caption = formatGempaDetail(latest, { userCoords: coords });
  const shakemap = await downloadShakemapBuffer(latest.Shakemap);

  if (shakemap) {
    await sock.sendMessage(jid, { image: shakemap, caption });
  } else {
    await sock.sendMessage(jid, { text: caption });
  }
}

registerLocationCallback("gempa", async (sock, jid, _user, location) => {
  try {
    await handleGempaDistanceForCoords(sock, jid, {
      lat: location.lat,
      lon: location.lon,
    });
  } catch (error) {
    log.error("Failed to compute gempa distance from location reply:", error);
    await sock.sendMessage(jid, {
      text: `${BotConfig.emoji.error} Gagal menghitung jarak gempa dari lokasimu. Coba lagi ya!`,
    });
  }
});

export class GempaCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "gempa",
    aliases: ["bmkg", "earthquake"],
    description: "Cek info gempa BMKG terbaru beserta peta guncangan & auto-alert grup.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}gempa — Info gempa terbaru + peta shakemap BMKG
• ${BotConfig.prefix}gempa jarak [lat,lon] — Hitung jarak episentrum dari lokasimu (atau reply share location)
• ${BotConfig.prefix}gempa terkini — 5 gempa terkini M≥5.0
• ${BotConfig.prefix}gempa dirasakan — 5 gempa terbaru yang dirasakan
• ${BotConfig.prefix}gempa alert on — Aktifkan peringatan gempa otomatis di grup (admin grup/bot)
• ${BotConfig.prefix}gempa alert off — Matikan peringatan gempa otomatis di grup
• ${BotConfig.prefix}gempa alert status — Cek status auto-alert grup ini`,
    category: "utility",
    commandClass: GempaCommand,
    cooldown: 5000,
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

    const sub = args[0]?.toLowerCase() || "";

    if (sub === "help") {
      await sock.sendMessage(jid, {
        text: GempaCommand.commandInfo.helpText || "",
      });
      return;
    }

    if (sub === "alert" || sub === "notif") {
      await this.handleAlertSubcommand(args.slice(1), jid, user, sock, msg);
      return;
    }

    if (
      sub === "jarak" ||
      sub === "dekat" ||
      sub === "lokasi" ||
      sub === "distance"
    ) {
      await this.handleDistanceSubcommand(args.slice(1), jid, user, sock, msg);
      return;
    }

    try {
      if (sub === "terkini" || sub === "list" || sub === "m5") {
        const list = await fetchRecentGempaList(5);
        await sock.sendMessage(jid, {
          text: formatGempaList(list, "5 Gempa Terkini M ≥ 5.0 (BMKG)"),
        });
        return;
      }

      if (sub === "dirasakan" || sub === "felt") {
        const list = await fetchFeltGempaList(5);
        await sock.sendMessage(jid, {
          text: formatGempaList(list, "5 Gempa Dirasakan Terbaru (BMKG)"),
        });
        return;
      }

      const latest = await fetchLatestGempa();
      const caption = formatGempaDetail(latest);
      const shakemap = await downloadShakemapBuffer(latest.Shakemap);

      if (shakemap) {
        await sock.sendMessage(jid, {
          image: shakemap,
          caption,
        });
      } else {
        await sock.sendMessage(jid, { text: caption });
      }
    } catch (error) {
      log.error("Error in !gempa command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal mengambil data BMKG saat ini. Coba lagi sebentar ya!`,
      });
    }
  }

  private async handleAlertSubcommand(
    subArgs: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    if (!jid.endsWith("@g.us")) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Fitur auto-alert gempa hanya tersedia untuk grup.`,
      });
      return;
    }

    const action = subArgs[0]?.toLowerCase() || "status";
    const client = await getMongoClient();
    const groupService = new GroupSettingService(client);

    if (action === "status") {
      const setting = await groupService.get(jid);
      const enabled = setting?.gempaAlertEnabled === true;
      await sock.sendMessage(jid, {
        text: enabled
          ? `${BotConfig.emoji.success} Auto-alert gempa BMKG untuk grup ini: *AKTIF*.`
          : `${BotConfig.emoji.info} Auto-alert gempa BMKG untuk grup ini: *NONAKTIF*.\nAktifkan dengan *${BotConfig.prefix}gempa alert on* (khusus admin grup/bot).`,
      });
      return;
    }

    const allowed = await isGroupAdminOrBotAdmin(sock, jid, user, msg);
    if (!allowed) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Hanya admin grup atau admin bot yang bisa mengubah pengaturan auto-alert gempa.`,
      });
      return;
    }

    if (action === "on" || action === "enable" || action === "aktif") {
      await groupService.setGempaAlertEnabled(jid, true, user);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.success} Auto-alert gempa BMKG *diaktifkan* untuk grup ini. Bot akan otomatis mengirim peringatan bila ada gempa baru tercatat di BMKG.`,
      });
      return;
    }

    if (action === "off" || action === "disable" || action === "nonaktif") {
      await groupService.setGempaAlertEnabled(jid, false, user);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.success} Auto-alert gempa BMKG *dimatikan* untuk grup ini.`,
      });
      return;
    }

    await sock.sendMessage(jid, {
      text: `${BotConfig.emoji.info} Gunakan: *${BotConfig.prefix}gempa alert on*, *off*, atau *status*.`,
    });
  }

  private async handleDistanceSubcommand(
    subArgs: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    const rawCoords = subArgs.join("").trim();
    const explicitCoords = rawCoords ? parseCoordinateString(rawCoords) : null;
    if (rawCoords && !explicitCoords) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Format koordinat tidak valid. Contoh: *${BotConfig.prefix}gempa jarak -6.2088,106.8456*`,
      });
      return;
    }

    const fromMsg = extractLocationFromMessage(msg, { includeQuoted: true });
    const coords = explicitCoords ?? (fromMsg ? { lat: fromMsg.lat, lon: fromMsg.lon } : null);

    if (coords) {
      try {
        await handleGempaDistanceForCoords(sock, jid, coords);
      } catch (error) {
        log.error("Error in !gempa jarak:", error);
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Gagal mengambil data BMKG saat ini.`,
        });
      }
      return;
    }

    await requestUserLocation(
      sock,
      jid,
      user,
      msg,
      "gempa",
      `📍 *Bagikan lokasimu* untuk menghitung jarak episentrum gempa BMKG terbaru.\n` +
        `• Di HP: tap tombol berbagi lokasi atau lampirkan → *Location*.\n` +
        `• Di WhatsApp Web: ketik koordinat manual, contoh *${BotConfig.prefix}gempa jarak -6.2088,106.8456*.\n\n` +
        `_Permintaan lokasi berlaku 5 menit._`,
    );
  }
}
