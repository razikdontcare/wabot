import axios from "axios";
import { BotConfig, log } from "../../infrastructure/config/config.js";

export interface SauceMatch {
  source: "SauceNAO" | "trace.moe";
  similarity: number; // 0-100
  title: string;
  subtitle?: string;
  author?: string;
  url?: string;
  extra?: string;
}

export interface SauceSearchResult {
  matches: SauceMatch[];
  usedSources: string[];
  notes: string[];
}

function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export async function searchTraceMoe(imageBuffer: Buffer): Promise<SauceMatch[]> {
  const form = new FormData();
  form.append(
    "image",
    new Blob([new Uint8Array(imageBuffer)], { type: "image/jpeg" }),
    "query.jpg",
  );

  const resp = await fetch("https://api.trace.moe/search?anilistInfo", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(15000),
  });

  if (!resp.ok) {
    throw new Error(`trace.moe HTTP ${resp.status}`);
  }

  const json = (await resp.json()) as {
    result?: Array<{
      anilist?: {
        id?: number;
        title?: { romaji?: string; english?: string; native?: string };
        isAdult?: boolean;
      };
      filename?: string;
      episode?: number | string | null;
      from?: number;
      to?: number;
      similarity?: number;
    }>;
  };

  const results = Array.isArray(json.result) ? json.result : [];
  return results.slice(0, 3).map((r) => {
    const title =
      r.anilist?.title?.english ||
      r.anilist?.title?.romaji ||
      r.anilist?.title?.native ||
      r.filename ||
      "Unknown Anime";
    const ep = r.episode != null ? `Ep ${r.episode}` : "Episode tidak diketahui";
    const time =
      typeof r.from === "number" ? ` @ ${formatTimestamp(r.from)}` : "";
    const anilistUrl = r.anilist?.id
      ? `https://anilist.co/anime/${r.anilist.id}`
      : undefined;

    return {
      source: "trace.moe" as const,
      similarity: Math.round((r.similarity ?? 0) * 1000) / 10,
      title,
      subtitle: `${ep}${time}`,
      url: anilistUrl,
    };
  });
}

export async function searchSauceNao(
  imageBuffer: Buffer,
  apiKey: string,
): Promise<SauceMatch[]> {
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(imageBuffer)], { type: "image/jpeg" }),
    "query.jpg",
  );

  const url = `https://saucenao.com/search.php?output_type=2&numres=5&api_key=${encodeURIComponent(apiKey)}`;
  const resp = await axios.post<{
    results?: Array<{
      header?: {
        similarity?: string;
        index_name?: string;
      };
      data?: {
        title?: string;
        source?: string;
        material?: string;
        characters?: string;
        member_name?: string;
        creator?: string | string[];
        author_name?: string;
        part?: string;
        est_time?: string;
        ext_urls?: string[];
      };
    }>;
  }>(url, form, { timeout: 15000 });

  const results = Array.isArray(resp.data?.results) ? resp.data.results : [];
  return results.slice(0, 3).map((item) => {
    const sim = Number.parseFloat(item.header?.similarity || "0") || 0;
    const d = item.data || {};
    const title =
      d.title ||
      d.source ||
      d.material ||
      item.header?.index_name ||
      "Artwork ditemukan";
    const creator = Array.isArray(d.creator)
      ? d.creator.join(", ")
      : d.creator || d.member_name || d.author_name;
    const subtitleParts: string[] = [];
    if (d.part) subtitleParts.push(`Part/Ep ${d.part}`);
    if (d.est_time) subtitleParts.push(`@ ${d.est_time}`);
    if (d.characters) subtitleParts.push(`Karakter: ${d.characters}`);

    return {
      source: "SauceNAO" as const,
      similarity: Math.round(sim * 10) / 10,
      title,
      subtitle: subtitleParts.length > 0 ? subtitleParts.join(" • ") : undefined,
      author: creator || undefined,
      url: d.ext_urls?.[0],
    };
  });
}

export async function searchImageSauce(
  imageBuffer: Buffer,
  mode: "auto" | "anime" | "art" = "auto",
): Promise<SauceSearchResult> {
  const apiKey = (BotConfig.saucenaoApiKey || process.env.SAUCENAO_API_KEY || "").trim();
  const matches: SauceMatch[] = [];
  const usedSources: string[] = [];
  const notes: string[] = [];

  if (mode === "anime") {
    usedSources.push("trace.moe");
    const animeMatches = await searchTraceMoe(imageBuffer);
    matches.push(...animeMatches);
  } else if (mode === "art") {
    if (!apiKey) {
      notes.push(
        "SAUCENAO_API_KEY belum diatur di server, jadi mode --art tidak bisa mengakses SauceNAO.",
      );
    } else {
      usedSources.push("SauceNAO");
      const artMatches = await searchSauceNao(imageBuffer, apiKey);
      matches.push(...artMatches);
    }
  } else {
    // Auto mode: run SauceNAO if key is available, plus trace.moe
    if (apiKey) {
      try {
        usedSources.push("SauceNAO");
        const artMatches = await searchSauceNao(imageBuffer, apiKey);
        matches.push(...artMatches);
      } catch (err) {
        log.warn("SauceNAO lookup failed, continuing with trace.moe:", err);
        notes.push("SauceNAO gagal diakses, fallback ke trace.moe.");
      }
    }

    const bestArt = matches[0]?.similarity ?? 0;
    if (!apiKey || bestArt < 75) {
      try {
        usedSources.push("trace.moe");
        const animeMatches = await searchTraceMoe(imageBuffer);
        matches.push(...animeMatches);
      } catch (err) {
        log.warn("trace.moe lookup failed:", err);
        notes.push("trace.moe gagal diakses.");
      }
    }
  }

  matches.sort((a, b) => b.similarity - a.similarity);
  return { matches: matches.slice(0, 4), usedSources, notes };
}

export function formatSauceResult(result: SauceSearchResult): string {
  const topSim = result.matches[0]?.similarity ?? 0;
  const lines: string[] = ["🔎 *Hasil Pencarian Sumber Gambar (!sauce)*", ""];

  if (result.matches.length === 0) {
    lines.push("Belum menemukan kecocokan otomatis.");
  } else {
    result.matches.forEach((m, idx) => {
      const confidence =
        m.similarity >= 85 ? "🟢" : m.similarity >= 65 ? "🟡" : "🔴";
      lines.push(
        `*${idx + 1}. ${m.title}* (${confidence} ${m.similarity}% — ${m.source})`,
      );
      if (m.subtitle) lines.push(`   📌 ${m.subtitle}`);
      if (m.author) lines.push(`   🎨 Kreator: ${m.author}`);
      if (m.url) lines.push(`   🔗 ${m.url}`);
      lines.push("");
    });
  }

  if (result.notes.length > 0) {
    for (const note of result.notes) {
      lines.push(`ℹ️ _${note}_`);
    }
    lines.push("");
  }

  if (topSim < 75) {
    lines.push(
      "💡 *Kemiripan rendah / bukan anime?* Coba cek manual:",
      "• Google Lens: https://lens.google.com/",
      "• SauceNAO: https://saucenao.com/",
      "• Yandex Images: https://yandex.com/images/",
    );
  }

  return lines.join("\n").trim();
}
