import { proto } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  fetchIndonesianHolidays,
  formatHolidayResponse,
  getJakartaTodayIso,
} from "../../domain/services/HolidayService.js";

const MONTH_ALIASES: Record<string, number> = {
  jan: 1,
  januari: 1,
  feb: 2,
  februari: 2,
  mar: 3,
  maret: 3,
  apr: 4,
  april: 4,
  mei: 5,
  may: 5,
  jun: 6,
  juni: 6,
  jul: 7,
  juli: 7,
  agu: 8,
  agt: 8,
  agustus: 8,
  aug: 8,
  sep: 9,
  sept: 9,
  september: 9,
  okt: 10,
  oct: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  des: 12,
  dec: 12,
  desember: 12,
};

export class LiburCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "libur",
    aliases: ["harilibur", "tanggalmerah", "holiday"],
    description: "Cek daftar hari libur nasional Indonesia dan hitung mundur libur terdekat.",
    helpText: `*Penggunaan:*
• ${BotConfig.prefix}libur — Hitung mundur & daftar hari libur terdekat tahun ini
• ${BotConfig.prefix}libur semua — Daftar lengkap seluruh libur nasional tahun ini
• ${BotConfig.prefix}libur <tahun> — Daftar libur nasional tahun tertentu (mis. 2026)
• ${BotConfig.prefix}libur <bulan> — Filter libur di bulan tertentu (mis. ${BotConfig.prefix}libur mei atau ${BotConfig.prefix}libur bulan)`,
    category: "utility",
    commandClass: LiburCommand,
    cooldown: 4000,
  };

  async handleCommand(
    args: string[],
    jid: string,
    _user: string,
    sock: WebSocketInfo,
    _sessionService: SessionService,
    _msg: proto.IWebMessageInfo,
  ): Promise<void> {
    void _user;
    void _sessionService;
    void _msg;

    if (args[0]?.toLowerCase() === "help") {
      await sock.sendMessage(jid, {
        text: LiburCommand.commandInfo.helpText || "",
      });
      return;
    }

    const todayIso = getJakartaTodayIso();
    const currentYear = Number(todayIso.slice(0, 4));
    const currentMonth = Number(todayIso.slice(5, 7));

    let year = currentYear;
    let monthFilter: number | undefined;
    let upcomingOnly = true;

    const arg0 = args[0]?.toLowerCase() || "";
    if (arg0 === "semua" || arg0 === "all" || arg0 === "full") {
      upcomingOnly = false;
    } else if (arg0 === "bulan" || arg0 === "bulanini") {
      monthFilter = currentMonth;
      upcomingOnly = false;
    } else if (/^\d{4}$/.test(arg0)) {
      year = Number(arg0);
      upcomingOnly = false;
    } else if (MONTH_ALIASES[arg0]) {
      monthFilter = MONTH_ALIASES[arg0];
      upcomingOnly = false;
      if (args[1] && /^\d{4}$/.test(args[1])) {
        year = Number(args[1]);
      }
    }

    try {
      const holidays = await fetchIndonesianHolidays(year);
      if (holidays.length === 0) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.info} Data hari libur untuk tahun *${year}* belum tersedia.`,
        });
        return;
      }

      await sock.sendMessage(jid, {
        text: formatHolidayResponse(holidays, year, {
          monthFilter,
          upcomingOnly,
          todayIso,
        }),
      });
    } catch (error) {
      log.error("Error in !libur command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Gagal mengambil data hari libur nasional. Coba lagi nanti ya!`,
      });
    }
  }
}
