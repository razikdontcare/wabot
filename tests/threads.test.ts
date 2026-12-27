import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { DownloaderCommand } from "../src/app/commands/DownloaderCommand.js";
import {
  downloadThreadsVideo,
  resolveThreadsVideos,
  ThreadsError,
} from "../src/shared/utils/threads.js";

const cdn = "https://video.cdninstagram.com";
const link = "https://www.threads.com/@user/post/Ab_1-?xmt=test";
const mp4 = Buffer.from("000000186674797069736f6d00000200", "hex");
const originalFetch = globalThis.fetch;

function page(posts: unknown[], meta = "") {
  return new Response(`<html><head>${meta}</head><body>
    <script type="application/json">invalid</script>
    <script nonce="abc" type="application/json">${JSON.stringify({ data: posts })}</script>
  </body></html>`);
}

function media(name: string) {
  return { video_versions: [{ url: `${cdn}/${name}.mp4` }] };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Threads downloader", () => {
  it("selects the highest resolution for the requested post only", async () => {
    const efg = Buffer.from('{"duration_s":12}').toString("base64url");
    const best = `${cdn}/hd.mp4?efg=${efg}&sig=xyz`;
    globalThis.fetch = (async () => page([
      { code: "Ab_1-", video_versions: [] },
      { code: "Ab_1-", video_versions: [
        { url: `${cdn}/sd.mp4`, width: 320, height: 240 },
        { url: best, width: 1080, height: 1920 },
        { url: "https://cdninstagram.com.example.org/a", width: 4096, height: 4096 },
      ] },
      { code: "reply", ...media("wrong") },
    ])) as typeof fetch;
    const videos = await resolveThreadsVideos(link);
    expect(videos).toHaveLength(1);
    expect(videos![0].url.href).toBe(best);
    expect(videos![0].duration).toBe(12);
  });

  it("resolves a share link through og:url, repost and quote", async () => {
    globalThis.fetch = (async () => page([{
      code: "abc",
      text_post_app_info: { share_info: { reposted_post: {
        text_post_app_info: { share_info: { quoted_post: media("quote") } },
      } } },
    }], '<meta content="https://threads.com/@test/post/abc" property="og:url">')) as typeof fetch;
    const videos = await resolveThreadsVideos("https://threads.net/share/xyz");
    expect(videos?.[0].url.pathname).toBe("/quote.mp4");
  });

  it("rejects redirects outside Threads and ignores lookalike domains", async () => {
    const request = mock(async () => Response.redirect("https://example.org/post/abc"));
    globalThis.fetch = request as unknown as typeof fetch;
    expect(await resolveThreadsVideos("https://threads.com.example.org/post/abc")).toBeNull();
    await expect(resolveThreadsVideos(link)).rejects.toThrow(ThreadsError);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not send a recommendation when the requested post has only images", async () => {
    globalThis.fetch = (async () => page([
      { code: "Ab_1-", image_versions2: {} }, { code: "another", ...media("wrong") },
    ])) as typeof fetch;
    await expect(resolveThreadsVideos(link)).rejects.toThrow("tidak memiliki video");
  });

  it("rejects invalid MP4 data and enforces the size limit even without content-length", async () => {
    const video = { url: new URL(`${cdn}/video.mp4`), title: "test" };
    globalThis.fetch = (async () => new Response("<html>login</html>")) as typeof fetch;
    await expect(downloadThreadsVideo(video, 100, mock())).rejects.toThrow("MP4");
    globalThis.fetch = (async () => new Response(mp4)) as typeof fetch;
    await expect(downloadThreadsVideo(video, 12, mock())).rejects.toThrow("File terlalu besar");
  });

  it("sends carousel videos in order from a quoted URL and cleans up each document", async () => {
    const command = new DownloaderCommand();
    const files: string[] = [];
    const names: string[] = [];
    const requests: string[] = [];
    globalThis.fetch = (async (input: string) => {
      requests.push(input);
      if (input.endsWith("/share/abc")) return Response.redirect("https://threads.com/t/Ab1");
      if (input.endsWith("/t/Ab1")) return page([{
        code: "Ab1", carousel_media: [media("first"), { media_type: 1 }, media("last")],
      }]);
      return new Response(mp4, { headers: { "content-length": String(mp4.length) } });
    }) as typeof fetch;
    spyOn(command as any, "sendWithTimeout").mockImplementation(async (_sock, _jid, message: any) => {
      files.push(message.document.url);
      names.push(message.fileName);
      expect(await readFile(message.document.url)).toEqual(mp4);
      return true;
    });
    const sock = { sendMessage: mock(async () => ({ key: { id: "message" } })) };
    await command.handleCommand(["--doc"], "jid", "user", sock as any, {} as any, {
      message: { extendedTextMessage: { contextInfo: {
        quotedMessage: { conversation: "https://threads.net/share/abc" },
      } } },
    });
    expect(requests.slice(2)).toEqual([`${cdn}/first.mp4`, `${cdn}/last.mp4`]);
    expect(names).toEqual(["threads-ab1-1.mp4", "threads-ab1-3.mp4"]);
    for (const file of files) await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"))("prepares inline video, voice audio and MP3 documents with FFmpeg", async () => {
    const input = execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=s=128x128:d=0.2",
      "-f", "lavfi", "-i", "sine=duration=0.2", "-c:v", "libx264", "-c:a", "aac",
      "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
    ]);
    globalThis.fetch = (async (url: string) => url === link
      ? page([{ code: "Ab_1-", ...media("source") }])
      : new Response(input)) as typeof fetch;
    const command = new DownloaderCommand();
    const formats: string[] = [];
    spyOn(command as any, "sendWithTimeout").mockImplementation(async (_sock, _jid, message: any) => {
      const path = (message.video ?? message.audio ?? message.document).url;
      const bytes = await readFile(path);
      if (message.video) formats.push(bytes.toString("ascii", 4, 8));
      if (message.audio) formats.push(bytes.toString("ascii", 0, 4));
      if (message.document) formats.push(bytes.toString("ascii", 0, 3));
      return true;
    });
    const sock = { sendMessage: mock(async () => ({ key: { id: "message" } })) };
    for (const args of [[link], ["-a", link], ["audio", "--doc", link]]) {
      await command.handleCommand(args, "jid", "user", sock as any, {} as any, {});
    }
    expect(formats).toEqual(["ftyp", "OggS", "ID3"]);
  });
});
