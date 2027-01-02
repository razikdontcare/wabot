import { proto, AnyMessageContent, WAMediaUpload } from "baileys";
import { CommandInfo, CommandInterface } from "../handlers/CommandInterface.js";
import { BotConfig, log } from "../../infrastructure/config/config.js";
import { WebSocketInfo } from "../../shared/types/types.js";
import { SessionService } from "../../domain/services/SessionService.js";
import {
  YtDlpWrapper,
  YtDlpFileResult,
  YtDlpVideoInfo,
  DownloadProgress,
} from "../../shared/utils/ytdlp.js";
import extractUrlsFromText from "../../shared/utils/extractUrlsFromText.js";
import {
  downloadThreadsVideo,
  resolveThreadsVideos,
  ThreadsError,
} from "../../shared/utils/threads.js";
import {
  convertVideoFileToAudioFile,
  prepareWhatsAppAudio,
  prepareWhatsAppVideo,
  WHATSAPP_AUDIO_MIMETYPE,
} from "../../shared/utils/ffmpeg.js";
import { buildMediaMessageContent } from "../../shared/utils/mediaHelper.js";
import {
  registerPublicDownload,
  removePublicDownload,
} from "../../shared/utils/publicDownloadStore.js";
import {
  DownloadQueueManager,
  startDownloadQueueCleanup,
} from "../../shared/utils/downloadQueue.js";
import {
  sendInteractiveForm,
  sendOfferCard,
  sendReplyButtons,
} from "../../shared/utils/interactiveHelper.js";
import {
  registerPendingDownloadUrl,
  registerPendingForm,
} from "../handlers/interactiveRouter.js";
import { getEffectiveUserIds } from "../../shared/utils/userRoles.js";

export class DownloaderCommand extends CommandInterface {
  static commandInfo: CommandInfo = {
    name: "downloader",
    aliases: ["dl", "download", "yt", "youtube", "dla", "d", "ytdl"],
    description:
      "Download video or audio from YouTube, TikTok, Instagram, Threads, and other supported platforms.",
    helpText: `*Usage:*
• ${BotConfig.prefix}dl <url> — Download video or audio from YouTube, TikTok, IG, Threads, or other supported platforms.
• ${BotConfig.prefix}dl form — Buka form interaktif untuk memilih URL & format unduhan.
• ${BotConfig.prefix}dl pick <url> — Tampilkan tombol pilihan format (Video / Audio / Dokumen).
• ${BotConfig.prefix}dl https://www.threads.com/@user/post/kode — Unduh semua video dari postingan publik Threads.
• reply pesan lain yang berisi URL dengan ${BotConfig.prefix}dl
• ${BotConfig.prefix}dl -t mp4 <url> — Download menggunakan preset mp4
• ${BotConfig.prefix}dl --curl-ua <url> — Gunakan user-agent curl (untuk TikTok jika UA default yt-dlp gagal)

*Example:*
• ${BotConfig.prefix}dl https://vt.tiktok.com/ZSrG9QPK7/
• ${BotConfig.prefix}dl https://www.youtube.com/watch?v=dQw4w9WgXcQ`,
    category: "general",
    commandClass: DownloaderCommand,
    cooldown: 10000,
    maxUses: 5,
    vipBypassCooldown: true, // VIP users bypass cooldown
  };

  private ytdl = new YtDlpWrapper();
  private readonly SEND_TIMEOUT = 1800000; // 30 minutes timeout (for large file downloads)
  private readonly MAX_MEDIA_SIZE_MB = 100; // Limit for normal media send
  private readonly MAX_DOCUMENT_SIZE_MB = 512; // 512MB absolute limit
  private readonly TIKTOK_USER_AGENT = "curl/8.4.0";
  private queueManager = DownloadQueueManager.getInstance();

  constructor() {
    super();
    // Initialize cleanup scheduler on first instantiation
    if (!this.queueManager) {
      startDownloadQueueCleanup();
    }
  }

  async handleCommand(
    args: string[],
    jid: string,
    user: string,
    sock: WebSocketInfo,
    sessionService: SessionService,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    if (args.length > 0 && args[0] === "help") {
      await sock.sendMessage(jid, {
        text: `Usage: ${DownloaderCommand.commandInfo.helpText}`,
      });
      return;
    }

    const firstLower = args[0]?.toLowerCase();
    if (firstLower === "form") {
      await this.sendDownloadForm(jid, user, sock, msg);
      return;
    }

    if (firstLower === "pick") {
      const pickUrl =
        extractUrlsFromText(args.slice(1).join(" "))[0] ||
        this.extractQuotedUrl(msg);
      if (!pickUrl) {
        await sock.sendMessage(jid, {
          text: `Silakan masukkan URL yang valid. Contoh: *${BotConfig.prefix}dl pick https://vt.tiktok.com/...*`,
        });
        return;
      }
      const token = registerPendingDownloadUrl({
        jid,
        userIds: getEffectiveUserIds(user, msg),
        url: pickUrl,
      });
      await sendReplyButtons(sock, jid, {
        title: "📥 Pilih Format Unduhan",
        body: `Link terdeteksi:\n${pickUrl}\n\nPilih format yang diinginkan:`,
        footer: "Berlaku 10 menit • 1x pakai",
        buttons: [
          { id: `dl:${token}:video`, text: "🎬 Video" },
          { id: `dl:${token}:audio`, text: "🎵 Audio" },
          { id: `dl:${token}:doc`, text: "📄 Dokumen" },
        ],
      });
      return;
    }

    let downloadMode: "audio" | "video" = "video";
    let sendAsDocument = false;
    let useCurlUserAgent = false;

    const flags = args.map((a) => a.toLowerCase());
    if (flags.some((a) => ["audio", "a", "-a", "--audio", "mp3"].includes(a)))
      downloadMode = "audio";
    if (flags.some((a) => ["video", "v", "-v", "--video", "mp4"].includes(a)))
      downloadMode = "video";

    let preset: string | undefined = undefined;
    const tIndex = flags.indexOf("-t");
    if (tIndex !== -1 && tIndex + 1 < flags.length) {
      preset = flags[tIndex + 1];
    } else {
      const tFlag = flags.find((f) => f.startsWith("-t"));
      if (tFlag) {
        if (tFlag.includes("=")) {
          preset = tFlag.split("=")[1];
        } else if (tFlag.length > 2) {
          preset = tFlag.substring(2);
        }
      }
    }

    if (preset) {
      if (["mp3", "m4a", "audio", "aac"].includes(preset)) {
        downloadMode = "audio";
      } else if (["mp4", "mkv", "video"].includes(preset)) {
        downloadMode = "video";
      }
    }

    if (
      flags.some((a) =>
        ["document", "doc", "d", "-d", "--doc", "--document"].includes(a),
      )
    )
      sendAsDocument = true;
    if (
      flags.some((a) =>
        [
          "curl-ua",
          "--curl-ua",
          "curl",
          "--curl",
        ].includes(a),
      )
    ) {
      useCurlUserAgent = true;
    }
    log.info("Download mode set to:", downloadMode);

    let url = extractUrlsFromText(args.join(" "))[0] || null;
    if (!url && msg.message?.extendedTextMessage?.contextInfo?.quotedMessage) {
      const quoted = msg.message.extendedTextMessage.contextInfo.quotedMessage;
      let quotedText = "";
      if (quoted?.conversation) quotedText = quoted.conversation;
      else if (quoted?.extendedTextMessage?.text)
        quotedText = quoted.extendedTextMessage.text;
      else if (quoted?.imageMessage?.caption)
        quotedText = quoted.imageMessage.caption;
      if (quotedText) {
        const urls = extractUrlsFromText(quotedText);
        url = urls[0] || null;
      }
    }

    if (!url) {
      if (args.length === 0) {
        await this.sendDownloadForm(jid, user, sock, msg);
        return;
      }
      await sock.sendMessage(jid, {
        text: "Silakan masukkan URL yang valid atau balas pesan yang berisi URL.",
      });
      return;
    }

    // Check download queue
    const queueEntry = this.queueManager.addToQueue({
      id: `${jid}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      url,
      jid,
      user,
      timestamp: Date.now(),
      status: "pending",
    });
    const downloadId = `${jid}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    if (!this.queueManager.canStart()) {
      await sock.sendMessage(jid, {
        text: `⏳ Download Anda dalam antrian.\n📍 Posisi: ${queueEntry.position + 1}/${queueEntry.queueSize}\n⏸️ Tunggu giliran Anda...`,
      });
      return;
    }

    // Mark download as started
    this.queueManager.startDownload(downloadId);

    try {
      const statusMsg = await sock.sendMessage(jid, {
        text: "🔍 Mengambil informasi media...",
      });
      const progressMessageKey = statusMsg?.key;

      let lastProgressUpdate = 0;
      const progressUpdateInterval = 3000;
      let isUpdating = false;

      const handleProgress = async (progress: DownloadProgress) => {
        if (
          !progress ||
          typeof progress.percent !== "number" ||
          typeof progress.speed !== "number"
        ) {
          return;
        }

        const now = Date.now();
        if (
          now - lastProgressUpdate > progressUpdateInterval &&
          !isUpdating &&
          progressMessageKey
        ) {
          isUpdating = true;
          lastProgressUpdate = now;

          try {
            const speedMBps = (progress.speed / (1024 * 1024)).toFixed(2);
            const percent = progress.percent.toFixed(1);
            const progressBar = this.createProgressBar(progress.percent);

            let text = `📥 *Downloading ${downloadMode.toUpperCase()}*\n\n`;
            text += `${progressBar} ${percent}%\n\n`;
            text += `⚡ Speed: ${speedMBps} MB/s\n`;

            if (
              progress.totalBytes &&
              typeof progress.totalBytes === "number"
            ) {
              const sizeMB = (progress.totalBytes / (1024 * 1024)).toFixed(1);
              const eta = progress.eta || 0;
              const etaMinutes = Math.floor(eta / 60);
              const etaSeconds = eta % 60;
              const etaText =
                etaMinutes > 0
                  ? `${etaMinutes}m ${etaSeconds}s`
                  : `${etaSeconds}s`;

              text += `📦 Size: ${sizeMB}MB\n`;
              text += `⏱️ ETA: ${etaText}`;
            }

            await sock.sendMessage(jid, {
              text: text,
              edit: progressMessageKey,
            });
          } catch (error) {
            log.warn("Failed to edit progress message:", error);
          } finally {
            isUpdating = false;
          }
        }
      };

      if (progressMessageKey) {
        await sock.sendMessage(jid, {
          text: "🔄 Memulai download...",
          edit: progressMessageKey,
        });
      }

      const deliver = async (result: YtDlpFileResult) => {
        const sent = await this.sendDownload(
          result, downloadMode, sendAsDocument, sock, jid, progressMessageKey,
        );
        if (!sent) this.queueManager.failDownload(downloadId, "Media delivery failed");
        return sent;
      };

      const videos = await resolveThreadsVideos(url);
      if (videos) {
        // Download and send sequentially so carousel parts don't accumulate on disk.
        for (const video of videos) {
          let result = await downloadThreadsVideo(
            video, this.MAX_DOCUMENT_SIZE_MB * 1024 ** 2, handleProgress,
          );
          // Inline audio is extracted directly from MP4 by prepareWhatsAppAudio.
          if (downloadMode === "audio" &&
            (sendAsDocument || result.size > this.MAX_MEDIA_SIZE_MB * 1024 ** 2)) {
            const unlinkInput = result.cleanup;
            try {
              const audio = await convertVideoFileToAudioFile(result.filePath);
              result = { ...result, ...audio, filename: `${video.title}.mp3` };
            } finally {
              await unlinkInput();
            }
          }
          if (!(await deliver(result))) return;
        }
      } else {
        const isTikTok = this.isTikTokUrl(url);
        let videoInfo: YtDlpVideoInfo | undefined;
        let downloadResult;

        try {
          videoInfo = await this.ytdl.getVideoInfo(url, {
            proxy: isTikTok ? process.env.PROXY : undefined,
            userAgent: isTikTok && useCurlUserAgent ? this.TIKTOK_USER_AGENT : undefined,
          });

          downloadResult = await this.ytdl.downloadToFile(url, {
            audioOnly: downloadMode === "audio",
            useAria2c: false,
            concurrentFragments: 5,
            proxy: isTikTok ? process.env.PROXY : undefined,
            onProgress: handleProgress,
            videoInfo: videoInfo,
            userAgent: isTikTok && useCurlUserAgent ? this.TIKTOK_USER_AGENT : undefined,
            preset: preset || (downloadMode === "video" ? "mp4" : undefined),
          });
        } catch (error) {
          if (isTikTok) {
            log.warn("yt-dlp failed for TikTok, attempting fallback to TTDL API:", error);
            downloadResult = await this.downloadFromTtdlFallback(url, downloadMode, progressMessageKey, sock, jid);
            if (!videoInfo) {
              videoInfo = downloadResult.metadata;
            }
          } else {
            throw error;
          }
        }
        if (!(await deliver({ ...downloadResult, metadata: videoInfo }))) return;
      }
      this.queueManager.completeDownload(downloadId);
    } catch (error) {
      log.error("Download failed:", error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.queueManager.failDownload(downloadId, errorMessage);
      await this.handleDownloadError(error, sock, jid);
    }
  }

  private async sendDownload(
    downloadResult: YtDlpFileResult,
    downloadMode: "audio" | "video",
    sendAsDocument: boolean,
    sock: WebSocketInfo,
    jid: string,
    progressMessageKey: proto.IMessageKey | undefined | null,
  ): Promise<boolean> {
    const videoInfo = downloadResult.metadata;
    const durationText = this.formatDuration(videoInfo?.duration || 0);
    const title = videoInfo?.title || "Unknown";

    let fileSize = downloadResult.size ||
      (videoInfo?.filesize as number) ||
      (videoInfo?.filesize_approx as number) ||
      0;

    if (!sendAsDocument && fileSize <= this.MAX_MEDIA_SIZE_MB * 1024 ** 2) {
      const isVideo = downloadMode === "video";
      const prepare = isVideo ? prepareWhatsAppVideo : prepareWhatsAppAudio;
      let prepared;
      try {
        prepared = await prepare(downloadResult.filePath);
      } catch (error) {
        await downloadResult.cleanup();
        log.error(`Failed to prepare WhatsApp ${downloadMode}:`, error);
        await sock.sendMessage(jid, {
          text: `❌ ${isVideo ? "Video" : "Audio"} tidak dapat disiapkan untuk WhatsApp.`,
          ...(progressMessageKey ? { edit: progressMessageKey } : {}),
        });
        return false;
      }
      if (prepared) {
        await downloadResult.cleanup();
        downloadResult = { ...downloadResult, ...prepared };
        fileSize = prepared.size;
      }
    }

    const fileSizeMB = fileSize / (1024 * 1024);

    if (fileSize > 0 && fileSizeMB > this.MAX_DOCUMENT_SIZE_MB) {
      await downloadResult.cleanup();
      await sock.sendMessage(jid, {
        text: `❌ File terlalu besar (${fileSizeMB.toFixed(1)}MB). Maksimal limit bot adalah ${this.MAX_DOCUMENT_SIZE_MB}MB.`,
      });
      return false;
    }

    const normalizedTitle = this.normalizeFilename(title);
    const fileExtension = downloadMode === "audio" ? "mp3" : "mp4";
    const fileName = `${normalizedTitle}.${fileExtension}`;
    const mimeType = downloadMode === "audio" ? "audio/mpeg" : "video/mp4";

    if (fileSizeMB > this.MAX_MEDIA_SIZE_MB) {
      const entry = registerPublicDownload({
        filePath: downloadResult.filePath,
        filename: fileName,
        size: fileSize,
        mimeType,
      });
      const baseUrl = this.getPublicDownloadBaseUrl();
      const link = `${baseUrl}/downloads/${entry.token}`;
      const expiresInSeconds = Math.max(
        0,
        Math.floor((entry.expiresAt - Date.now()) / 1000),
      );
      const expiresText = this.formatDuration(expiresInSeconds);

      try {
        const fallbackBody = `📦 File terlalu besar untuk dikirim lewat WhatsApp.\n🔗 Link download: ${link}\n⏳ Berlaku selama ${expiresText}.`;
        await sendOfferCard(sock, jid, {
          offerTitle: `Unduh ${title.slice(0, 40)}`,
          body: fallbackBody,
          footer: `Ukuran ${fileSizeMB.toFixed(1)} MB • Berlaku ${expiresText}`,
          copyCode: link,
          copyText: "Salin Link",
          url: link,
          urlText: "Unduh File",
          expiresAt: entry.expiresAt,
          fallbackText: fallbackBody,
        });
        if (progressMessageKey) {
          await sock.sendMessage(jid, {
            text: `✅ Download selesai!\n📹 *${title}*\n⏱️ Durasi: ${durationText}\n🔗 ${link}`,
            edit: progressMessageKey,
          });
        }
        return true;
      } catch (error) {
        await removePublicDownload(entry.token);
        throw error;
      }
    }

    const mediaSource: WAMediaUpload = { url: downloadResult.filePath };

    try {
      if (downloadMode === "audio") {
        if (sendAsDocument) {
          const message = buildMediaMessageContent({
            type: "document",
            media: mediaSource,
            mimetype: "audio/mpeg",
            fileName,
          });
          await this.sendWithTimeout(sock, jid, message);
        } else {
          const message = buildMediaMessageContent({
            type: "audio",
            media: mediaSource,
            mimetype: WHATSAPP_AUDIO_MIMETYPE,
          });
          await this.sendWithTimeout(sock, jid, message);
        }
      } else {
        if (fileSizeMB > 50) {
          await sock.sendMessage(jid, {
            text: "Mengirim video besar, mohon tunggu maksimal 5 menit.",
          });
        }

        if (sendAsDocument) {
          const message = buildMediaMessageContent({
            type: "document",
            media: mediaSource,
            mimetype: "video/mp4",
            fileName,
          });
          await this.sendWithTimeout(sock, jid, message);
        } else {
          const message = buildMediaMessageContent({
            type: "video",
            media: mediaSource,
            mimetype: "video/mp4",
          });
          await this.sendWithTimeout(sock, jid, message);
        }
      }
    } catch (error) {
      if (downloadMode === "audio") {
        log.error("Failed to send audio:", error);
        await sock.sendMessage(jid, {
          text: "Gagal mengirim audio. File mungkin terlalu besar atau koneksi timeout.",
        });
      } else {
        log.error("Failed to send video:", error);
        if (error instanceof Error && error.message.includes("timeout")) {
          await sock.sendMessage(jid, {
            text: "Timeout saat mengirim video. File mungkin terlalu besar.",
          });
        } else {
          await sock.sendMessage(jid, {
            text: "Gagal mengirim video. File mungkin terlalu besar atau terjadi kesalahan.",
          });
        }
      }
      return false;
    } finally {
      await downloadResult.cleanup();
    }

    if (progressMessageKey) {
      await sock.sendMessage(jid, {
        text: `✅ Download selesai!\n📹 *${title}*\n⏱️ Durasi: ${durationText}`,
        edit: progressMessageKey,
      });
    }
    return true;
  }

  private createProgressBar(percent: number): string {
    const size = 10;
    const progress = Math.round((size * percent) / 100);
    const emptyProgress = size - progress;
    const progressText = "█".repeat(progress);
    const emptyProgressText = "░".repeat(emptyProgress);
    return `[${progressText}${emptyProgressText}]`;
  }

  private async sendWithTimeout(
    sock: WebSocketInfo,
    jid: string,
    message: AnyMessageContent,
    timeoutMs: number = this.SEND_TIMEOUT,
  ): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Send timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      sock
        .sendMessage(jid, message)
        .then(() => {
          clearTimeout(timeout);
          resolve(true);
        })
        .catch((error) => {
          clearTimeout(timeout);
          reject(error);
        });
    });
  }

  private normalizeFilename(text: string): string {
    return text
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  private formatDuration(seconds: number): string {
    if (seconds === 0) return "Unknown";

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    const parts: string[] = [];

    if (hours > 0) parts.push(`${hours} jam`);
    if (minutes > 0) parts.push(`${minutes} menit`);
    if (secs > 0 || parts.length === 0) parts.push(`${secs} detik`);

    return parts.join(" ");
  }

  private extractQuotedUrl(msg: proto.IWebMessageInfo): string | null {
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const quotedText =
      quoted?.conversation ||
      quoted?.extendedTextMessage?.text ||
      quoted?.imageMessage?.caption ||
      "";
    return quotedText ? extractUrlsFromText(quotedText)[0] || null : null;
  }

  private async sendDownloadForm(
    jid: string,
    user: string,
    sock: WebSocketInfo,
    msg: proto.IWebMessageInfo,
  ): Promise<void> {
    const sent = await sendInteractiveForm(sock, jid, {
      title: "📥 Downloader Media",
      body: "Tempel URL YouTube/TikTok/IG/Threads lalu pilih format unduhan:",
      footer: `${BotConfig.name} Downloader`,
      fallbackText:
        `Gunakan perintah manual:\n` +
        `• *${BotConfig.prefix}dl <url>* (video)\n` +
        `• *${BotConfig.prefix}dl audio <url>* (audio)\n` +
        `• *${BotConfig.prefix}dl pick <url>* (pilih via tombol)`,
      form: {
        button: "Buka Form Download",
        steps: [
          {
            type: "text",
            label: "Link media",
            fields: [
              {
                id: "url",
                label: "URL (http/https)",
                required: true,
              },
            ],
          },
          {
            type: "choice",
            id: "mode",
            label: "Pilih format",
            default: "video",
            options: [
              { id: "video", title: "🎬 Video (MP4)" },
              { id: "audio", title: "🎵 Audio (OGG/Opus)" },
              { id: "doc_video", title: "📄 Video sebagai Dokumen" },
              { id: "doc_audio", title: "📄 Audio sebagai Dokumen (MP3)" },
            ],
          },
          {
            type: "pills",
            id: "extra",
            label: "Opsi TikTok (opsional)",
            default: "default",
            options: [
              { id: "default", title: "Normal" },
              { id: "curl_ua", title: "Mode curl-ua" },
            ],
          },
        ],
      },
    });

    registerPendingForm({
      kind: "dl_request",
      jid,
      userIds: getEffectiveUserIds(user, msg),
      messageId: sent?.key?.id ?? undefined,
      allowAnyGroupMember: jid.endsWith("@g.us"),
    });
  }

  private getPublicDownloadBaseUrl(): string {
    const baseUrl = process.env.PUBLIC_DOWNLOAD_BASE_URL ||
      `http://${process.env.BOT_HOST || "localhost"}:${process.env.BOT_PORT || 5000}`;
    return baseUrl.replace(/\/$/, ""); // Remove trailing slash
  }

  private isTikTokUrl(input: string): boolean {
    try {
      const hostname = new URL(input).hostname.toLowerCase();
      return (
        hostname === "tiktok.com" ||
        hostname.endsWith(".tiktok.com") ||
        hostname.includes("tiktok.com")
      );
    } catch {
      return false;
    }
  }

  private async handleDownloadError(
    error: unknown,
    sock: WebSocketInfo,
    jid: string,
  ): Promise<void> {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (error instanceof ThreadsError) {
      await sock.sendMessage(jid, { text: `❌ ${error.message}` });
    } else if (errorMessage.includes("timeout")) {
      await sock.sendMessage(jid, {
        text: "⏰ Timeout saat mengunduh. Coba lagi atau gunakan URL yang berbeda.",
      });
    } else if (errorMessage.includes("too long")) {
      await sock.sendMessage(jid, {
        text: `⏱️ ${errorMessage}`,
      });
    } else if (errorMessage.includes("Live streams")) {
      await sock.sendMessage(jid, {
        text: "📺 Live stream tidak didukung. Gunakan video yang sudah selesai.",
      });
    } else if (errorMessage.includes("Private video")) {
      await sock.sendMessage(jid, {
        text: "🔒 Video private tidak dapat diunduh.",
      });
    } else {
      await sock.sendMessage(jid, {
        text: "❌ Gagal mengunduh media. Periksa URL dan coba lagi.",
      });
    }
  }

  private async downloadFromTtdlFallback(
    url: string,
    downloadMode: "audio" | "video",
    progressMessageKey: proto.IMessageKey | undefined | null,
    sock: WebSocketInfo,
    jid: string,
  ): Promise<{
    filePath: string;
    filename: string;
    size: number;
    metadata: YtDlpVideoInfo;
    cleanup: () => Promise<void>;
  }> {
    const ttdlKey = process.env.TTDL_API_KEY;
    if (!ttdlKey) {
      throw new Error("TTDL_API_KEY environment variable is not set");
    }

    if (progressMessageKey) {
      await sock.sendMessage(jid, {
        text: "⏳ yt-dlp gagal. Menghubungi server fallback TikTok...",
        edit: progressMessageKey,
      });
    }

    const apiUrl = `https://ttdl.razik.id/api/v1/tiktok?url=${encodeURIComponent(url)}`;
    const response = await fetch(apiUrl, {
      headers: {
        "X-API-Key": ttdlKey,
      },
    });

    if (!response.ok) {
      throw new Error(`TTDL API returned status ${response.status}`);
    }

    const contentType = response.headers.get("content-type") || "";
    let mediaUrl = "";
    let title = "tiktok-video";
    let duration = 0;

    if (contentType.includes("application/json")) {
      interface TTDLResponse {
        data?: {
          description?: string;
          title?: string;
          media?: {
            music?: {
              playUrl?: string;
              playAddr?: string;
              duration?: number;
            };
            video?: {
              playUrl?: string;
              playAddr?: string;
              duration?: number;
            };
          };
        };
      }
      const json = await response.json() as TTDLResponse;

      if (json.data) {
        if (json.data.description) {
          title = json.data.description;
        } else if (json.data.title) {
          title = json.data.title;
        }

        if (downloadMode === "audio") {
          mediaUrl = json.data.media?.music?.playUrl || json.data.media?.music?.playAddr || "";
          duration = json.data.media?.music?.duration || 0;
        } else {
          mediaUrl = json.data.media?.video?.playAddr || json.data.media?.video?.playUrl || "";
          duration = json.data.media?.video?.duration || 0;
        }
      }

      if (!mediaUrl) {
        const findUrls = (obj: unknown): string[] => {
          const urls: string[] = [];
          if (!obj) return urls;
          if (typeof obj === "string") {
            if (obj.startsWith("http://") || obj.startsWith("https://")) {
              urls.push(obj);
            }
          } else if (typeof obj === "object" && obj !== null) {
            const record = obj as Record<string, unknown>;
            for (const key in record) {
              if (Object.prototype.hasOwnProperty.call(record, key)) {
                urls.push(...findUrls(record[key]));
              }
            }
          }
          return urls;
        };

        const allUrls = findUrls(json);
        const selected = this.selectBestUrl(allUrls, downloadMode);
        if (!selected) {
          throw new Error("No media URL found in fallback API response");
        }
        mediaUrl = selected;
      }
    } else {
      mediaUrl = apiUrl;
    }

    if (progressMessageKey) {
      await sock.sendMessage(jid, {
        text: "📥 Mengunduh media dari server fallback...",
        edit: progressMessageKey,
      });
    }

    const mediaResponse = await fetch(mediaUrl);
    if (!mediaResponse.ok) {
      throw new Error(`Failed to download media from fallback URL: ${mediaResponse.statusText}`);
    }

    const arrayBuffer = await mediaResponse.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { randomUUID } = await import("crypto");
    const { tmpdir } = await import("os");
    const { join } = await import("path");
    const { promises: fs } = await import("fs");

    const tempId = randomUUID();
    const ext = downloadMode === "audio" ? "mp3" : "mp4";
    const tempDir = tmpdir();
    const filePath = join(tempDir, `ytdlp_fallback_${tempId}.${ext}`);

    await fs.writeFile(filePath, buffer);

    const cleanup = async () => {
      await fs.unlink(filePath).catch(() => {});
    };

    return {
      filePath,
      filename: `${this.normalizeFilename(title)}.${ext}`,
      size: buffer.length,
      metadata: {
        id: tempId,
        title: title,
        duration: duration,
      },
      cleanup,
    };
  }

  private selectBestUrl(urls: string[], downloadMode: "audio" | "video"): string | null {
    if (urls.length === 0) return null;
    let bestUrl = urls[0];
    let bestScore = -100;

    for (const url of urls) {
      let score = 0;
      if (downloadMode === "audio") {
        if (url.includes("music") || url.includes("audio") || url.includes(".mp3") || url.includes(".m4a")) {
          score += 10;
        }
      } else {
        if (url.includes("nowatermark") || url.includes("no_watermark")) {
          score += 10;
        }
        if (url.includes(".mp4")) {
          score += 5;
        }
        if (url.includes("music") || url.includes("audio") || url.includes(".mp3")) {
          score -= 20;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestUrl = url;
      }
    }
    return bestUrl;
  }
}
