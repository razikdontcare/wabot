import {proto} from 'baileys';
import NodeCache from 'node-cache';
import {CommandInfo, CommandInterface} from '../handlers/CommandInterface.js';
import {WebSocketInfo} from '../../shared/types/types.js';
import {SessionService} from '../../domain/services/SessionService.js';
import {BotConfig} from '../../infrastructure/config/config.js';
import {
    prepareWhatsAppAudio,
    prepareWhatsAppVideo,
    WHATSAPP_AUDIO_MIMETYPE,
} from '../../shared/utils/ffmpeg.js';
import {buildMediaMessageContent} from '../../shared/utils/mediaHelper.js';
import {sendListMessage} from '../../shared/utils/interactiveHelper.js';

const YTS_CHAT_CACHE_TTL_SECONDS = 10 * 60;
const YTS_CHAT_CACHE_KEY = Symbol.for('wabot.yts.latestChatResults');
const latestChatYtsResults: NodeCache =
    ((globalThis as Record<symbol, unknown>)[YTS_CHAT_CACHE_KEY] as NodeCache | undefined) ??
    (() => {
        const cache = new NodeCache({
            stdTTL: YTS_CHAT_CACHE_TTL_SECONDS,
            checkperiod: 60,
            useClones: false,
        });
        (globalThis as Record<symbol, unknown>)[YTS_CHAT_CACHE_KEY] = cache;
        return cache;
    })();

export function clearYtsChatCacheForTests(): void {
    latestChatYtsResults.flushAll();
}

export function setLatestChatYtsResults(
    jid: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    videos: any[],
): void {
    latestChatYtsResults.set(jid, {videos});
}

export function getLatestChatYtsResults(
    jid: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any[] | undefined {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return latestChatYtsResults.get<{ videos: any[] }>(jid)?.videos;
}

export class YTSearchCommand extends CommandInterface {
    static commandInfo: CommandInfo = {
        name: 'ytsearch',
        aliases: ['yts'],
        description: 'Cari video di YouTube dan tampilkan hasilnya.',
        helpText: `*Penggunaan:*
• ${BotConfig.prefix}ytsearch <query> — Cari video di YouTube
• ${BotConfig.prefix}yts <query> — Alias untuk ytsearch
• ${BotConfig.prefix}ytsearch help — Tampilkan bantuan ini

*Contoh:*
• ${BotConfig.prefix}ytsearch Naykilla Kasih Aba Aba
`,
        category: 'general',
        commandClass: YTSearchCommand,
        cooldown: 5000,
        maxUses: 10,
    };

    async handleCommand(
        args: string[],
        jid: string,
        user: string,
        sock: WebSocketInfo,
        sessionService: SessionService,
        _msg: proto.IWebMessageInfo
    ): Promise<void> {
        // Jika tidak ada argumen atau help
        if (args.length === 0 || args[0].toLowerCase() === 'help') {
            await sock.sendMessage(jid, {
                text: YTSearchCommand.commandInfo.helpText || 'Bantuan tidak tersedia.',
            });
            return;
        }

        // Jika input berupa angka (atau angka + audio), artinya user ingin download dari hasil pencarian terakhir
        const nomor = parseInt(args[0], 10);
        if (!isNaN(nomor)) {
            // Cek session hasil pencarian user dulu, lalu fallback ke cache level-chat (10 menit)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const session = await sessionService.getSession<{ videos: any[] }>(jid, user);
            const videos = session?.data?.videos ?? getLatestChatYtsResults(jid);
            if (!videos || videos.length < nomor || nomor < 1) {
                await sock.sendMessage(jid, {
                    text: 'Tidak ada hasil pencarian sebelumnya atau nomor tidak valid. Silakan cari dulu dengan ytsearch.',
                });
                return;
            }
            const video = videos[nomor - 1];
            if (!video) {
                await sock.sendMessage(jid, {text: 'Nomor video tidak ditemukan.'});
                return;
            }
            // Cek apakah user ingin audio saja
            const isAudio = args.length > 1 && args[1].toLowerCase() === 'audio';
            await sock.sendMessage(jid, {
                text: `Mengunduh ${isAudio ? 'audio' : 'video'} dari: ${video.title}`,
            });
            try {
                const {YtDlpWrapper} = await import('../../shared/utils/ytdlp.js');
                const ytdl = new YtDlpWrapper();

                // Track progress for ETA updates
                let lastProgressUpdate = 0;
                const progressUpdateInterval = 10000; // Update every 10 seconds
                const onProgress = async (progress: {
                    percent: number;
                    downloadedBytes: number;
                    totalBytes: number;
                    speed: number;
                    eta: number;
                }) => {
                    const now = Date.now();
                    if (now - lastProgressUpdate > progressUpdateInterval) {
                        lastProgressUpdate = now;
                        const sizeMB = (progress.totalBytes / (1024 * 1024)).toFixed(1);
                        const downloadedMB = (progress.downloadedBytes / (1024 * 1024)).toFixed(1);
                        const speedMBps = (progress.speed / (1024 * 1024)).toFixed(2);
                        const etaMinutes = Math.floor(progress.eta / 60);
                        const etaSeconds = progress.eta % 60;
                        const etaText = etaMinutes > 0 ? `${etaMinutes}m ${etaSeconds}s` : `${etaSeconds}s`;

                        try {
                            await sock.sendMessage(jid, {
                                text: `📥 ${progress.percent.toFixed(1)}% | ${downloadedMB}/${sizeMB}MB | ${speedMBps} MB/s | ETA: ${etaText}`,
                            });
                        } catch (_error) {
                            // Ignore progress send errors
                        }
                    }
                };

                // Download directly to disk so Baileys streams via `{ url }` instead of buffering in RAM
                let fileResult = await ytdl.downloadToFile(video.url, {
                    audioOnly: isAudio,
                    useAria2c: true,
                    concurrentFragments: 5,
                    onProgress,
                });

                try {
                    const fileSizeMB = fileResult.size / (1024 * 1024);
                    if (fileSizeMB > 100) {
                        await sock.sendMessage(jid, {
                            text: `❌ File terlalu besar (${fileSizeMB.toFixed(1)}MB). Maksimal 100MB.`,
                        });
                        return;
                    }

                    if (isAudio) {
                        const prepared = await prepareWhatsAppAudio(fileResult.filePath);
                        if (prepared) {
                            await fileResult.cleanup();
                            fileResult = {...fileResult, ...prepared};
                        }
                        await sock.sendMessage(
                            jid,
                            buildMediaMessageContent({
                                type: 'audio',
                                media: {url: fileResult.filePath},
                                mimetype: WHATSAPP_AUDIO_MIMETYPE,
                            }),
                        );
                    } else {
                        const prepared = await prepareWhatsAppVideo(fileResult.filePath);
                        if (prepared) {
                            await fileResult.cleanup();
                            fileResult = {...fileResult, ...prepared};
                        }
                        await sock.sendMessage(
                            jid,
                            buildMediaMessageContent({
                                type: 'video',
                                media: {url: fileResult.filePath},
                                mimetype: 'video/mp4',
                            }),
                        );
                    }
                } finally {
                    await fileResult.cleanup();
                }
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } catch (error: any) {
                await sock.sendMessage(jid, {
                    text: `Gagal mengunduh: ${error?.message || error}`,
                });
            }
            return;
        }

        // Jika bukan angka, lakukan pencarian seperti biasa
        const query = args.join(' ');
        try {
            const yts = (await import('yt-search')).default;
            const result = await yts(query);

            if (!result || !result.videos || result.videos.length === 0) {
                await sock.sendMessage(jid, {
                    text: `Tidak ada hasil ditemukan untuk: ${query}`,
                });
                return;
            }

            const videos = result.videos.filter((v) => v.duration.seconds < 1800).slice(0, 5);
            if (videos.length === 0) {
                await sock.sendMessage(jid, {
                    text: `Tidak ada video berdurasi di bawah 30 menit untuk: ${query}`,
                });
                return;
            }
            let text = `*Hasil Pencarian: ${query}*\n\n`;

            videos.forEach((video, index) => {
                text += `*${index + 1}.* ${video.title} oleh ${video.author.name}\n`;
                text += `URL: ${video.url}\n`;
                text += `Durasi: ${video.timestamp} | Views: ${video.views}\n\n`;
            });

            // Simpan hasil ke session user dan cache level-chat agar anggota grup lain juga bisa memilih
            await sessionService.setSession(jid, user, 'ytsearch', {videos});
            setLatestChatYtsResults(jid, videos);

            text += `Gunakan kembali perintah dengan nomor urutan (misal: 1 atau 2 audio) untuk download video/audio, atau tap menu di bawah.`;

            await sendListMessage(sock, jid, {
                body: text,
                footer: 'Tap untuk langsung mengunduh',
                buttonText: 'Pilih Video / Audio',
                sections: [
                    {
                        title: '🎬 Unduh Video',
                        rows: videos.map((video, index) => ({
                            id: `cmd:yts ${index + 1}`,
                            title: `${index + 1}. ${video.title}`,
                            description: `${video.timestamp} • ${video.author.name}`,
                        })),
                    },
                    {
                        title: '🎵 Unduh Audio',
                        rows: videos.map((video, index) => ({
                            id: `cmd:yts ${index + 1} audio`,
                            title: `${index + 1}. ${video.title}`,
                            description: `${video.timestamp} • ${video.author.name}`,
                        })),
                    },
                ],
                fallbackText: text,
            });
        } catch (error) {
            console.error('Error during YouTube search:', error);
            await sock.sendMessage(jid, {
                text: 'Terjadi kesalahan saat mencari video di YouTube. Silakan coba lagi nanti.',
            });
        }
    }
}
