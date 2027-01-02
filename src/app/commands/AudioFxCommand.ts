import { normalizeMessageContent, proto } from "baileys";
import NodeCache from "node-cache";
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
  getContextInfo,
} from "../../shared/utils/mediaHelper.js";
import { sendListMessage } from "../../shared/utils/interactiveHelper.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";
import {
  WHATSAPP_AUDIO_FFMPEG_FLAGS,
  WHATSAPP_AUDIO_MIMETYPE,
} from "../../shared/utils/ffmpeg.js";

export const AUDIO_FX_PRESETS: Record<
  string,
  { filter: string; description: string }
> = {
  bass: {
    filter: "equalizer=f=94:width_type=o:width=2:g=16,dynaudnorm",
    description: "Bass boost tebal",
  },
  nightcore: {
    filter: "asetrate=44100*1.25,aresample=44100,atempo=1.0",
    description: "Tempo & pitch naik ala nightcore",
  },
  slowed: {
    filter: "asetrate=44100*0.84,aresample=44100,aecho=0.8:0.88:60:0.4",
    description: "Slowed + reverb santai",
  },
  "8d": {
    filter: "apulsator=hz=0.18",
    description: "Efek panning keliling 8D",
  },
  robot: {
    filter:
      "afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75",
    description: "Suara robotik",
  },
  chipmunk: {
    filter: "asetrate=44100*1.45,aresample=44100",
    description: "Suara melengking ala chipmunk",
  },
  deep: {
    filter: "asetrate=44100*0.72,aresample=44100",
    description: "Suara berat / deep voice",
  },
  reverse: {
    filter: "areverse",
    description: "Putar audio terbalik",
  },
  earrape: {
    filter: "acrusher=.1:1:64:0:log,volume=2.5",
    description: "Distorsi keras (earrape)",
  },
};

export const AUDIO_FX_NAMES = Object.keys(AUDIO_FX_PRESETS);

const PENDING_AUDIO_TTL_SECONDS = 5 * 60;
const PENDING_AUDIO_KEY = Symbol.for("wabot.audiofx.pendingSources");
const pendingAudioSources: NodeCache =
  ((globalThis as Record<symbol, unknown>)[PENDING_AUDIO_KEY] as NodeCache | undefined) ??
  (() => {
    const cache = new NodeCache({
      stdTTL: PENDING_AUDIO_TTL_SECONDS,
      checkperiod: 60,
      useClones: false,
    });
    (globalThis as Record<symbol, unknown>)[PENDING_AUDIO_KEY] = cache;
    return cache;
  })();

function normalizeUserKey(id: string): string {
  return id.replace(/:[^@]+@/, "@").toLowerCase();
}

function audioCacheKey(jid: string, userId: string): string {
  return `${jid}:${normalizeUserKey(userId)}`;
}

export function rememberPendingAudioSource(
  jid: string,
  userIds: string[],
  sourceMsg: proto.IWebMessageInfo,
): void {
  const normalizedIds = Array.from(
    new Set(userIds.map(normalizeUserKey).filter(Boolean)),
  );
  for (const id of normalizedIds) {
    pendingAudioSources.set(audioCacheKey(jid, id), {
      sourceMsg,
      ownerIds: normalizedIds,
    });
  }
}

export function getPendingAudioSource(
  jid: string,
  userIds: string[],
): proto.IWebMessageInfo | null {
  for (const id of userIds) {
    const hit = pendingAudioSources.get<{
      sourceMsg: proto.IWebMessageInfo;
      ownerIds: string[];
    }>(audioCacheKey(jid, id));
    if (hit) {
      return hit.sourceMsg;
    }
  }
  return null;
}

export function takePendingAudioSource(
  jid: string,
  userIds: string[],
): proto.IWebMessageInfo | null {
  for (const id of userIds) {
    const hit = pendingAudioSources.get<{
      sourceMsg: proto.IWebMessageInfo;
      ownerIds: string[];
    }>(audioCacheKey(jid, id));
    if (hit) {
      for (const ownerId of hit.ownerIds) {
        pendingAudioSources.del(audioCacheKey(jid, ownerId));
      }
      return hit.sourceMsg;
    }
  }
  return null;
}

export function clearPendingAudioSourcesForTests(): void {
  pendingAudioSources.flushAll();
}

function messageHasAudioOrVideo(msg: proto.IWebMessageInfo): boolean {
  const direct = normalizeMessageContent(msg.message);
  if (direct?.audioMessage || direct?.videoMessage) return true;
  const ctx = getContextInfo(msg);
  const quoted = normalizeMessageContent(ctx?.quotedMessage);
  return Boolean(quoted?.audioMessage || quoted?.videoMessage);
}

export async function applyAudioEffectToFile(
  inputBuffer: Buffer,
  presetName: string,
  outputAsOggOpus: boolean,
): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
  const preset = AUDIO_FX_PRESETS[presetName];
  if (!preset) {
    throw new Error(`Efek tidak dikenal: ${presetName}`);
  }

  const workDir = join(tmpdir(), `afx-${randomUUID()}`);
  await fs.mkdir(workDir, { recursive: true });
  const inPath = join(workDir, "input.media");
  const outPath = join(workDir, outputAsOggOpus ? "output.ogg" : "output.mp3");
  const cleanup = () => fs.rm(workDir, { recursive: true, force: true }).catch(() => {});

  try {
    await fs.writeFile(inPath, inputBuffer);

    const ffArgs = [
      "-y",
      "-i",
      inPath,
      "-vn",
      "-af",
      preset.filter,
      ...(outputAsOggOpus
        ? [...WHATSAPP_AUDIO_FFMPEG_FLAGS, "-b:a", "64k", "-vbr", "on"]
        : ["-c:a", "libmp3lame", "-b:a", "128k"]),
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
            new Error(`ffmpeg audiofx gagal (${code}): ${stderr.slice(-260)}`),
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

export async function applyAudioEffect(
  inputBuffer: Buffer,
  presetName: string,
  outputAsOggOpus: boolean,
): Promise<Buffer> {
  const result = await applyAudioEffectToFile(
    inputBuffer,
    presetName,
    outputAsOggOpus,
  );
  try {
    return await fs.readFile(result.filePath);
  } finally {
    await result.cleanup();
  }
}

export class AudioFxCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "audiofx",
    aliases: ["afx", "soundfx", "efekaudio"],
    description: "Ubah audio atau voice note dengan berbagai efek suara via FFmpeg.",
    helpText: `*Penggunaan:*
• Reply audio / voice note / video dengan ${BotConfig.prefix}audiofx <efek>
• Tambahkan \`--vn\` untuk kirim sebagai voice note atau \`--file\` untuk file MP3

*Daftar Efek:*
${AUDIO_FX_NAMES.map((k) => `• \`${k}\` — ${AUDIO_FX_PRESETS[k].description}`).join("\n")}

*Contoh:*
Reply VN -> ${BotConfig.prefix}audiofx nightcore
Reply audio -> ${BotConfig.prefix}audiofx slowed --file`,
    category: "utility",
    commandClass: AudioFxCommand,
    cooldown: 10000,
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

    if (args[0]?.toLowerCase() === "help" || args[0]?.toLowerCase() === "list") {
      await sock.sendMessage(jid, {
        text: AudioFxCommand.commandInfo.helpText || "",
      });
      return;
    }

    if (args.length === 0) {
      if (messageHasAudioOrVideo(msg)) {
        rememberPendingAudioSource(jid, getEffectiveUserIds(user, msg), msg);
        await sendListMessage(sock, jid, {
          title: "🎛️ Pilih Efek Audio",
          body: "Audio/video terdeteksi! Pilih efek suara dari daftar di bawah:\n_Menu berlaku 5 menit._",
          footer: `${BotConfig.name} AudioFX`,
          buttonText: "Pilih Efek Audio",
          sections: [
            {
              title: "Daftar Efek",
              rows: AUDIO_FX_NAMES.map((key) => ({
                id: `cmd:audiofx ${key}`,
                title: key,
                description: AUDIO_FX_PRESETS[key].description,
              })),
            },
          ],
          fallbackText: AudioFxCommand.commandInfo.helpText || "",
        });
        return;
      }

      await sock.sendMessage(jid, {
        text: AudioFxCommand.commandInfo.helpText || "",
      });
      return;
    }

    let forceVn = false;
    let forceFile = false;
    let presetKey = "";

    for (const token of args) {
      const lower = token.toLowerCase();
      if (lower === "--vn" || lower === "--ptt") {
        forceVn = true;
      } else if (lower === "--file" || lower === "--mp3") {
        forceFile = true;
      } else if (!presetKey) {
        presetKey = lower;
      }
    }

    if (!AUDIO_FX_PRESETS[presetKey]) {
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} Efek *${presetKey || "(kosong)"}* tidak tersedia.\nPilihan: ${AUDIO_FX_NAMES.map((n) => `\`${n}\``).join(", ")}`,
      });
      return;
    }

    try {
      let media = await downloadMediaFromMessageOrQuote(
        msg,
        jid,
        sock,
        ["audio", "video"],
        DEFAULT_MAX_MEDIA_BYTES,
      );
      if (!media) {
        const pendingSource = getPendingAudioSource(
          jid,
          getEffectiveUserIds(user, msg),
        );
        if (pendingSource) {
          media = await downloadMediaFromMessageOrQuote(
            pendingSource,
            jid,
            sock,
            ["audio", "video"],
            DEFAULT_MAX_MEDIA_BYTES,
          );
        }
      }
      if (!media) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Reply ke audio, voice note, atau video dengan *${BotConfig.prefix}audiofx ${presetKey}*!`,
        });
        return;
      }

      if (media.seconds && media.seconds > 600) {
        await sock.sendMessage(jid, {
          text: `${BotConfig.emoji.error} Durasi media terlalu panjang (maksimal 10 menit).`,
        });
        return;
      }

      const sendAsPtt = forceVn ? true : forceFile ? false : Boolean(media.ptt);
      const outputAsOggOpus = !forceFile;
      const output = await applyAudioEffectToFile(
        media.buffer,
        presetKey,
        outputAsOggOpus,
      );

      try {
        if (forceFile) {
          await sock.sendMessage(
            jid,
            buildMediaMessageContent({
              type: "document",
              media: { url: output.filePath },
              mimetype: "audio/mpeg",
              fileName: `audiofx-${presetKey}.mp3`,
            }),
          );
        } else {
          await sock.sendMessage(
            jid,
            buildMediaMessageContent({
              type: "audio",
              media: { url: output.filePath },
              mimetype: WHATSAPP_AUDIO_MIMETYPE,
              ptt: sendAsPtt,
            }),
          );
        }
      } finally {
        await output.cleanup();
      }
    } catch (error) {
      log.error("Error in !audiofx command:", error);
      await sock.sendMessage(jid, {
        text: `${BotConfig.emoji.error} ${error instanceof Error ? error.message : "Gagal memproses efek audio."}`,
      });
    }
  }
}
