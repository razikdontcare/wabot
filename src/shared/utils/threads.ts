import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { parse } from "node-html-parser";
import type { DownloadProgress, YtDlpFileResult } from "./ytdlp.js";

const threadsHost = /(^|\.)threads\.(com|net)$/i;
const mediaHost = /(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i;
const postPath = /^\/(?:@[^/]+\/post|t|post)\/([\w-]+)\/?$/;

export class ThreadsError extends Error {}

interface VideoVersion {
  url: string;
  width?: number;
  height?: number;
}

interface Post {
  video_versions?: VideoVersion[];
  video_duration?: number;
  carousel_media?: Post[];
  text_post_app_info?: {
    linked_inline_media?: Post;
    share_info?: {
      reposted_post?: Post;
      quoted_post?: Post;
      quoted_attachment_post?: Post;
    };
  };
}

interface ThreadsVideo {
  url: URL;
  title: string;
  duration?: number;
}

function allowed(url: URL, hosts: RegExp): boolean {
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    hosts.test(url.hostname);
}

// Validate each hop before following short links or CDN redirects.
async function request(url: URL, hosts: RegExp, headers: HeadersInit, signal: AbortSignal) {
  for (let hop = 0; hop <= 5; hop++) {
    if (!allowed(url, hosts)) throw new ThreadsError("Tujuan tautan Threads tidak didukung.");
    const response = await fetch(url.href, { headers, signal, redirect: "manual" });
    if (response.ok) return { response, url };
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) {
      throw new ThreadsError(`Threads gagal memuat media (HTTP ${response.status}).`);
    }
    url = new URL(location, url);
  }
  throw new ThreadsError("Terlalu banyak pengalihan tautan Threads.");
}

function bestVideo(media: Post): VideoVersion | undefined {
  if (!Array.isArray(media.video_versions)) return;
  const area = (v: VideoVersion) => Number(v.width || 0) * Number(v.height || 0);
  let best: VideoVersion | undefined;
  for (const version of media.video_versions) {
    const url = URL.parse(version?.url);
    if (!url || !allowed(url, mediaHost)) continue;
    if (!best || area(version) > area(best)) best = version;
  }
  return best;
}

function duration(media: Post, url: URL): number | undefined {
  const efg = url.searchParams.get("efg");
  if (efg) {
    try {
      const data = JSON.parse(Buffer.from(efg, "base64url").toString());
      if (Number(data.duration_s) > 0) return Number(data.duration_s);
    } catch {
      // The CDN's optional metadata may be absent or opaque.
    }
  }
  return Number(media.video_duration) || undefined;
}

function resolvePost(post: Post, code: string, depth = 0): ThreadsVideo[] {
  const parts = Array.isArray(post.carousel_media) && post.carousel_media.length
    ? post.carousel_media : [post];
  const videos: ThreadsVideo[] = [];
  for (const [index, media] of parts.entries()) {
    if (!media) continue;
    const version = bestVideo(media);
    if (!version) continue;
    const url = new URL(version.url);
    const part = parts.length > 1 ? `-${index + 1}` : "";
    videos.push({ url, title: `Threads-${code}${part}`, duration: duration(media, url) });
  }
  if (videos.length || depth >= 4) return videos;

  const info = post.text_post_app_info;
  const share = info?.share_info;
  for (const embedded of [
    info?.linked_inline_media, share?.reposted_post, share?.quoted_post, share?.quoted_attachment_post,
  ]) {
    if (!embedded) continue;
    const nested = resolvePost(embedded, code, depth + 1);
    if (nested.length) return nested;
  }
  return [];
}

export async function resolveThreadsVideos(input: string): Promise<ThreadsVideo[] | null> {
  const url = URL.parse(input.startsWith("www.") ? `https://${input}` : input);
  if (!url || !threadsHost.test(url.hostname)) return null;
  const originalCode = postPath.exec(url.pathname)?.[1];
  if (!originalCode && !/^\/share\/[\w-]+\/?$/.test(url.pathname)) {
    throw new ThreadsError("Gunakan tautan postingan Threads seperti /@user/post/kode atau /t/kode.");
  }
  url.protocol = "https:";
  const { response, url: finalUrl } = await request(url, threadsHost, {
    "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
  }, AbortSignal.timeout(30_000));
  const page = parse(await response.text());
  const canonical = page.querySelector('meta[property="og:url"], meta[name="og:url"]')?.getAttribute("content");
  const canonicalUrl = canonical && URL.parse(canonical, finalUrl);
  const code = originalCode ||
    (canonicalUrl && allowed(canonicalUrl, threadsHost) && postPath.exec(canonicalUrl.pathname)?.[1]) ||
    postPath.exec(finalUrl.pathname)?.[1];
  if (!code) throw new ThreadsError("Kode postingan Threads tidak ditemukan.");

  // Relay payloads also contain replies and recommendations. Only resolve the requested post.
  let found = false;
  for (const script of page.querySelectorAll('script[type="application/json"]')) {
    const stack: unknown[] = [];
    try {
      stack.push(JSON.parse(script.rawText));
    } catch {
      continue;
    }
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if ("code" in node && node.code === code) {
        found = true;
        const videos = resolvePost(node as Post, code);
        if (videos.length) return videos;
      }
      for (const value of Object.values(node)) stack.push(value);
    }
  }
  throw new ThreadsError(found
    ? "Postingan Threads ini tidak memiliki video MP4 yang bisa diunduh."
    : "Postingan Threads tidak ditemukan. Pastikan postingan publik dan masih tersedia.");
}

export async function downloadThreadsVideo(
  video: ThreadsVideo,
  maxBytes: number,
  onProgress: (progress: DownloadProgress) => void,
): Promise<YtDlpFileResult> {
  const { response } = await request(video.url, mediaHost, {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    Referer: "https://www.threads.com/",
  }, AbortSignal.timeout(600_000));
  if (!response.body) throw new ThreadsError("Video Threads kosong.");
  const totalBytes = Number(response.headers.get("content-length")) || 0;
  const tooLarge = new ThreadsError(`File terlalu besar. Batas unduhan ${maxBytes / 1024 ** 2} MB.`);
  const invalidVideo = new ThreadsError("Video Threads yang diterima bukan MP4 yang valid.");
  if (totalBytes > maxBytes) {
    await response.body.cancel();
    throw tooLarge;
  }

  const filePath = join(tmpdir(), `threads_${randomUUID()}.mp4`);
  const cleanup = () => unlink(filePath).catch(() => {});
  const started = Date.now();
  let size = 0;
  const header = Buffer.alloc(12);
  const reader = response.body.getReader();
  async function* validatedChunks() {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) return;
      if (size < header.length) {
        header.set(chunk.subarray(0, header.length - size), size);
        if (size + chunk.length >= header.length && header.toString("ascii", 4, 8) !== "ftyp") {
          throw invalidVideo;
        }
      }
      size += chunk.length;
      if (size > maxBytes) throw tooLarge;
      if (totalBytes) {
        const speed = size * 1000 / Math.max(1, Date.now() - started);
        onProgress({
          percent: Math.min(100, size * 100 / totalBytes),
          downloadedBytes: size,
          totalBytes,
          speed,
          eta: Math.max(0, Math.ceil((totalBytes - size) / speed)),
        });
      }
      yield chunk;
    }
  }
  try {
    await pipeline(validatedChunks(), createWriteStream(filePath));
    if (size < header.length || (totalBytes && size !== totalBytes)) throw invalidVideo;
    return {
      filePath, size, cleanup, filename: `${video.title}.mp4`,
      metadata: { id: video.title, title: video.title, duration: video.duration },
    };
  } catch (error) {
    await reader.cancel().catch(() => {});
    await cleanup();
    throw error;
  }
}
