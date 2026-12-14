import {execFile, spawn} from 'child_process';
import {promises as fs} from 'fs';
import {tmpdir} from 'os';
import {extname, join} from 'path';
import {randomUUID} from 'crypto';
import {promisify} from 'util';

const execFileAsync = promisify(execFile);

/**
 * Official Baileys MIME type for WhatsApp audio messages / voice notes.
 * See: https://baileys.wiki/messaging/media-messages
 */
export const WHATSAPP_AUDIO_MIMETYPE = 'audio/ogg; codecs=opus';

/**
 * Official Baileys FFmpeg flags for cross-device compatible OGG/Opus audio.
 * Equivalent to: ffmpeg -i input -c:a libopus -ac 1 -avoid_negative_ts make_zero output.ogg
 */
export const WHATSAPP_AUDIO_FFMPEG_FLAGS = [
    '-c:a',
    'libopus',
    '-ac',
    '1',
    '-avoid_negative_ts',
    'make_zero',
] as const;

interface ConversionOptions {
    /**
     * Timeout in milliseconds (default: 30000)
     */
    timeout?: number;
    /**
     * FFmpeg binary path (default: 'ffmpeg')
     */
    ffmpegPath?: string;
}

interface MediaProbe {
    format: { format_name: string };
    streams: {
        codec_type: string;
        codec_name: string;
        profile?: string;
        pix_fmt?: string;
        has_b_frames?: number;
        channels?: number;
        channel_layout?: string;
    }[];
}

export async function prepareWhatsAppVideo(inputPath: string): Promise<{
    filePath: string;
    size: number;
    cleanup: () => Promise<void>;
} | undefined> {
    const {stdout} = await execFileAsync('ffprobe', [
        '-v', 'error', '-show_entries',
        'format=format_name:stream=codec_type,codec_name,profile,pix_fmt,has_b_frames,channels,channel_layout',
        '-of', 'json', inputPath,
    ], {timeout: 30_000});
    const {format, streams} = JSON.parse(stdout) as MediaProbe;
    const videos = streams.filter(stream => stream.codec_type === 'video');
    const audio = streams.filter(stream => stream.codec_type === 'audio');
    const [video] = videos;
    if (!video) throw new Error('Downloaded file contains no video stream');

    const compatibleProfile = ['Baseline', 'Constrained Baseline', 'Main'].includes(video.profile ?? '') ||
        (video.profile === 'High' && video.has_b_frames === 0);
    const twoChannelAudio = audio[0]?.channels === 2;
    const unusualLayout = twoChannelAudio && audio[0].channel_layout !== 'stereo';
    if (!unusualLayout && extname(inputPath).toLowerCase() === '.mp4' && format.format_name.split(',').includes('mp4') &&
        videos.length === 1 && video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && compatibleProfile &&
        audio.length <= 1 && audio.every(stream => stream.codec_name === 'aac')) {
        return;
    }

    const filePath = join(tmpdir(), `whatsapp_video_${randomUUID()}.mp4`);
    const cleanup = () => fs.unlink(filePath).catch(() => {});
    try {
        await executeFFmpeg('ffmpeg', [
            '-v', 'error', '-nostdin', '-xerror', '-i', inputPath,
            '-map', '0:V:0', '-map', '0:a:0?',
            '-vf', 'scale=ceil(iw/2)*2:ceil(ih/2)*2',
            '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
            // Layout can change to LFE+LFE2 mid-stream. Map by index before resampling.
            ...(twoChannelAudio ? ['-af', 'channelmap=map=0|1:channel_layout=stereo'] : []),
            '-c:a', 'aac', '-profile:a', 'aac_low', '-ac', '2', '-movflags', '+faststart', filePath,
        ], 300_000);
        const {size} = await fs.stat(filePath);
        return {filePath, size, cleanup};
    } catch (error) {
        await cleanup();
        throw error;
    }
}

/**
 * Ensures an audio file on disk is mono OGG/Opus per Baileys media-messages docs:
 * `ffmpeg -i input -c:a libopus -ac 1 -avoid_negative_ts make_zero output.ogg`
 * Returns `undefined` if `inputPath` is already a compatible mono OGG/Opus file.
 */
export async function prepareWhatsAppAudio(
    inputPath: string,
    options: ConversionOptions = {},
): Promise<{
    filePath: string;
    size: number;
    cleanup: () => Promise<void>;
} | undefined> {
    const {timeout = 120_000, ffmpegPath = 'ffmpeg'} = options;
    const {stdout} = await execFileAsync('ffprobe', [
        '-v', 'error', '-show_entries',
        'format=format_name:stream=codec_type,codec_name,channels',
        '-of', 'json', inputPath,
    ], {timeout: 30_000});
    const {format, streams} = JSON.parse(stdout) as MediaProbe;
    const audioStreams = streams.filter(stream => stream.codec_type === 'audio');
    const videoStreams = streams.filter(stream => stream.codec_type === 'video');
    const [audio] = audioStreams;
    if (!audio) throw new Error('Media file contains no audio stream');

    const isOggContainer = format.format_name.split(',').includes('ogg');
    if (
        extname(inputPath).toLowerCase() === '.ogg' &&
        isOggContainer &&
        videoStreams.length === 0 &&
        audioStreams.length === 1 &&
        audio.codec_name === 'opus' &&
        audio.channels === 1
    ) {
        return;
    }

    const filePath = join(tmpdir(), `whatsapp_audio_${randomUUID()}.ogg`);
    const cleanup = () => fs.unlink(filePath).catch(() => {});
    try {
        await executeFFmpeg(
            ffmpegPath,
            [
                '-v', 'error', '-nostdin', '-xerror', '-y',
                '-i', inputPath,
                '-vn',
                ...WHATSAPP_AUDIO_FFMPEG_FLAGS,
                filePath,
            ],
            timeout,
        );
        const {size} = await fs.stat(filePath);
        return {filePath, size, cleanup};
    } catch (error) {
        await cleanup();
        throw error;
    }
}

/**
 * Converts audio buffer to WhatsApp-compatible mono OGG/Opus buffer using FFmpeg:
 * `ffmpeg -i input -vn -c:a libopus -ac 1 -avoid_negative_ts make_zero output.ogg`
 */
export async function convertMp3ToOgg(inputBuffer: Uint8Array, options: ConversionOptions = {}): Promise<Uint8Array> {
    const {timeout = 30000, ffmpegPath = 'ffmpeg'} = options;

    // Generate unique temporary file names
    const tempDir = tmpdir();
    const sessionId = randomUUID();
    const inputPath = join(tempDir, `ffmpeg_input_${sessionId}.mp3`);
    const outputPath = join(tempDir, `ffmpeg_output_${sessionId}.ogg`);

    try {
        // Write input buffer to temporary file
        await fs.writeFile(inputPath, Buffer.from(inputBuffer));

        // Execute FFmpeg command using official Baileys libopus/mono/timestamp flags
        await executeFFmpeg(
            ffmpegPath,
            ['-y', '-i', inputPath, '-vn', ...WHATSAPP_AUDIO_FFMPEG_FLAGS, outputPath],
            timeout
        );

        // Read output buffer
        const result = await fs.readFile(outputPath);
        return new Uint8Array(result);
    } finally {
        // Clean up temporary files
        await Promise.allSettled([fs.unlink(inputPath).catch(() => {
        }), fs.unlink(outputPath).catch(() => {
        })]);
    }
}

/**
 * Converts a video file on disk to an audio file on disk using FFmpeg.
 * For `ogg`, uses the official Baileys libopus/mono/avoid_negative_ts flags.
 */
export async function convertVideoFileToAudioFile(
    inputPath: string,
    options: ConversionOptions & {
        format?: 'mp3' | 'ogg' | 'wav' | 'm4a';
        bitrate?: string;
    } = {},
): Promise<{
    filePath: string;
    size: number;
    cleanup: () => Promise<void>;
}> {
    const {
        timeout = 60000,
        ffmpegPath = 'ffmpeg',
        format = 'mp3',
        bitrate = '192k',
    } = options;

    const outputPath = join(tmpdir(), `ffmpeg_audio_output_${randomUUID()}.${format}`);
    const cleanup = () => fs.unlink(outputPath).catch(() => {});

    const args =
        format === 'ogg'
            ? [
                '-y',
                '-i',
                inputPath,
                '-vn',
                ...WHATSAPP_AUDIO_FFMPEG_FLAGS,
                '-b:a',
                bitrate,
                outputPath,
            ]
            : [
                '-y',
                '-i',
                inputPath,
                '-vn',
                '-ar',
                '44100',
                '-ac',
                '2',
                '-b:a',
                bitrate,
                ...(format === 'm4a' ? ['-c:a', 'aac'] : format === 'mp3' ? ['-c:a', 'libmp3lame'] : []),
                outputPath,
            ];

    try {
        await executeFFmpeg(ffmpegPath, args, timeout);
        const {size} = await fs.stat(outputPath);
        return {filePath: outputPath, size, cleanup};
    } catch (error) {
        await cleanup();
        throw error;
    }
}

/**
 * Converts video buffer to audio buffer using FFmpeg.
 * For `ogg`, uses official Baileys flags: `-c:a libopus -ac 1 -avoid_negative_ts make_zero`.
 */
export async function convertVideoToAudio(
    inputBuffer: Uint8Array,
    options: ConversionOptions & {
        /**
         * Output format: mp3, ogg, wav, m4a (default: mp3)
         */
        format?: 'mp3' | 'ogg' | 'wav' | 'm4a';
        /**
         * Audio bitrate (default: 192k)
         */
        bitrate?: string;
    } = {}
): Promise<Uint8Array> {
    const tempDir = tmpdir();
    const sessionId = randomUUID();
    const inputPath = join(tempDir, `ffmpeg_video_input_${sessionId}.mp4`);

    let converted: { filePath: string; size: number; cleanup: () => Promise<void> } | undefined;
    try {
        await fs.writeFile(inputPath, Buffer.from(inputBuffer));
        converted = await convertVideoFileToAudioFile(inputPath, options);
        const result = await fs.readFile(converted.filePath);
        return new Uint8Array(result);
    } finally {
        await Promise.allSettled([
            fs.unlink(inputPath).catch(() => {}),
            converted?.cleanup().catch(() => {}),
        ]);
    }
}

/**
 * Execute FFmpeg with given arguments
 */
function executeFFmpeg(ffmpegPath: string, args: string[], timeout: number): Promise<void> {
    return new Promise((resolve, reject) => {
        const process = spawn(ffmpegPath, args, {
            stdio: ['pipe', 'pipe', 'pipe'],
        });

        let _stdout = '';
        let stderr = '';
        let timedOut = false;
        const timeoutId = setTimeout(() => {
            timedOut = true;
            process.kill('SIGKILL');
        }, timeout);

        // Collect output
        process.stdout?.on('data', (data) => {
            _stdout += data.toString();
        });

        process.stderr?.on('data', (data) => {
            stderr += data.toString();
        });

        // Handle process completion
        process.on('close', (code) => {
            clearTimeout(timeoutId);
            if (timedOut) {
                reject(new Error(`FFmpeg process timed out after ${timeout}ms`));
            } else if (code === 0) {
                resolve();
            } else {
                reject(new Error(`FFmpeg process exited with code ${code}. stderr: ${stderr}`));
            }
        });

        // Handle process errors
        process.on('error', (error) => {
            clearTimeout(timeoutId);
            reject(new Error(`Failed to start FFmpeg process: ${error.message}`));
        });
    });
}
