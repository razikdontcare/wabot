import { web_fetch, type WebFetchOptions } from "./ai_tools.js";
import { createSource, type ReadingSource } from "./readingSources.js";

export function isYouTubeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      host === "youtu.be" ||
      host === "youtube.com" ||
      host.endsWith(".youtube.com")
    );
  } catch {
    return false;
  }
}

export function extractFirstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>()]+/i);
  return match ? match[0].replace(/[.,!?;:]+$/, "") : null;
}

export async function extractWebArticle(url: string, options: WebFetchOptions = {}): Promise<ReadingSource> {
  let article: ReadingSource | undefined;
  const result = await web_fetch(url, { timeout: 15_000, ...options }, ({ title, content, url: finalUrl }) => {
    if (content.length < 80) throw new Error("Artikel terlalu singkat atau membutuhkan JavaScript.");
    article = createSource(title + " — " + finalUrl, [content]);
  });
  if (!article) throw new Error(result.startsWith("Error") || result.startsWith("Failed")
    ? result : "Konten URL tidak bisa dibaca sebagai artikel.");
  return article;
}
