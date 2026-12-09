import { proto } from "baileys";
import { spawn } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  buildMediaMessageContent,
  DEFAULT_MAX_MEDIA_BYTES,
  downloadMediaFromMessageOrQuote,
} from "../../shared/utils/mediaHelper.js";
import {
  WHATSAPP_AUDIO_FFMPEG_FLAGS,
  WHATSAPP_AUDIO_MIMETYPE,
} from "../../shared/utils/ffmpeg.js";

/**
 * Parses timestamps like "12", "1:30", "01:02:15", "12.5" into seconds.
 */
export function parseMediaTimestamp(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;

  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    return Number.parseFloat(cleaned);
  }

  const parts = cleaned.split(":");
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map((p) => Number.parseFloat(p));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (nums.length === 2) {
      return nums[0] * 60 + nums[1];
    }
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }

  return null;
}

export function formatSecondsClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

async function trimMediaToFile(
  inputBuffer: Buffer,
  kind: "video" | "audio",
  startSec: number,
  durationSec: number,
): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
  const workDir = join(tmpdir(), `trim-${randomUUID()}`);
  await fs.mkdir(workDir, { recursive: true });
  const inPath = join(workDir, "input.media");
  const outPath = join(workDir, kind === "video" ? "out.mp4" : "out.ogg");
  const cleanup = () => fs.rm(workDir, { recursive: true, force: true }).catch(() => {});

  try {
    await fs.writeFile(inPath, inputBuffer);

    const ffArgs =
      kind === "video"
        ? [
            "-y",
            "-ss",
            String(startSec),
            "-i",
            inPath,
            "-t",
            String(durationSec),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "veryfast",
            "-crf",
            "26",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            outPath,
          ]
        : [
            "-y",
            "-ss",
            String(startSec),
            "-i",
            inPath,
            "-t",
            String(durationSec),
            "-vn",
            ...WHATSAPP_AUDIO_FFMPEG_FLAGS,
            "-b:a",
            "64k",
            outPath,
          ];

    await new Promise<void>((resolve, reject) => {
      const proc = spawn("ffmpeg", ffArgs);
      let stderr = "";
      proc.stderr.on("data", (d) => {
        stderr += String(d);
      });
      proc.on("error", reject);
      proc.on("close", (code) => {
        if (code === 0) resolve();
        else
          reject(
            new Error(`ffmpeg trim gagal (${code}): ${stderr.slice(-260)}`),
          );
      });
    });

    await fs.unlink(inPath).catch(() => {});
    return { filePath: outPath, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export class TrimCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "trim",
    aliases: ["cut", "potong"],
    description: "Potong video atau audio berdasarkan waktu mulai dan selesai.",
    helpText: `*Penggunaan:*
• Reply/kirim video atau audio dengan:
  ${BotConfig.prefix}trim <mulai> <selesai>
• Mendukung format detik (\`10 35\`), menit:detik (\`0:10 0:35\`), atau durasi relatif (\`0:10 +15\`)

*Contoh:*
Reply video -> ${BotConfig.prefix}trim 0:05 0:20
Reply audio -> ${BotConfig.prefix}trim 15 +30`,
    category: "utility",
    commandClass: TrimCommand,
    cooldown: 12000,
  };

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

    if (args.length === 0 || args[0]?.toLowerCase() === "help") {
      await sock.sendMessage(jid, {
        text: TrimCommand.commandInfo.helpText || "",
      });
      return;
    }

    if (args.length < 2) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Masukkan waktu mulai dan selesai!\nContoh: *${BotConfig.prefix}trim 0:10 0:35* atau *${BotConfig.prefix}trim 10 +20*`,
      });
      return;
    }

    const startSec = parseMediaTimestamp(args[0]);
    const endArg = args[1].trim();
    let endSec: number | null = null;

    if (startSec !== null && endArg.startsWith("+")) {
      const rel = parseMediaTimestamp(endArg.slice(1));
      if (rel !== null) endSec = startSec + rel;
    } else {
      endSec = parseMediaTimestamp(endArg);
    }

    if (startSec === null || endSec === null || endSec <= startSec) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Format waktu tidak valid atau waktu selesai harus lebih besar dari waktu mulai.\nContoh: *${BotConfig.prefix}trim 0:05 0:25*`,
      });
      return;
    }

    const durationSec = endSec - startSec;
    if (durationSec > 300) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Durasi potongan maksimal adalah 5 menit (300 detik).`,
      });
      return;
    }

    try {
      const media = await downloadMediaFromMessageOrQuote(
        msg,
        jid,
        sock,
        ["video", "audio"],
        DEFAULT_MAX_MEDIA_BYTES,
      );
      if (!media || (media.kind !== "video" && media.kind !== "audio")) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Kirim atau reply video/audio yang ingin dipotong dengan *${BotConfig.prefix}trim ${args[0]} ${args[1]}*!`,
        });
        return;
      }

      const trimmed = await trimMediaToFile(
        media.buffer,
        media.kind,
        startSec,
        durationSec,
      );

      try {
        if (media.kind === "video") {
          await sock.sendMessage(
            jid,
            buildMediaMessageContent({
              type: "video",
              media: { url: trimmed.filePath },
              mimetype: "video/mp4",
              caption: `✂️ Dipotong (${formatSecondsClock(startSec)} → ${formatSecondsClock(endSec)})`,
            }),
          );
        } else {
          await sock.sendMessage(
            jid,
            buildMediaMessageContent({
              type: "audio",
              media: { url: trimmed.filePath },
              mimetype: WHATSAPP_AUDIO_MIMETYPE,
              ptt: Boolean(media.ptt),
            }),
          );
        }
      } finally {
        await trimmed.cleanup();
      }
    } catch (error) {
      log.error("Error in !trim command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal memotong media."}`,
      });
    }
  }
}
