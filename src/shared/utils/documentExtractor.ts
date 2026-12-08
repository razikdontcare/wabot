import { extractText } from "unpdf";

export const MAX_AI_DOCUMENT_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_AI_DOCUMENT_CHARS = 15_000;

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".csv",
  ".tsv",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".java",
  ".go",
  ".rs",
  ".c",
  ".cpp",
  ".h",
  ".cs",
  ".php",
  ".rb",
  ".sh",
  ".bash",
  ".sql",
  ".yml",
  ".yaml",
  ".toml",
  ".ini",
  ".env",
  ".log",
]);

const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
]);

function getLowerExtension(fileName?: string | null): string {
  if (!fileName) return "";
  const trimmed = fileName.trim().toLowerCase();
  const dot = trimmed.lastIndexOf(".");
  return dot >= 0 ? trimmed.slice(dot) : "";
}

export function isPdfDocument(
  mimetype?: string | null,
  fileName?: string | null,
): boolean {
  const mime = (mimetype || "").split(";")[0].trim().toLowerCase();
  return mime === "application/pdf" || getLowerExtension(fileName) === ".pdf";
}

export function isTextDocument(
  mimetype?: string | null,
  fileName?: string | null,
): boolean {
  const mime = (mimetype || "").split(";")[0].trim().toLowerCase();
  if (mime.startsWith("text/")) return true;
  if (TEXT_MIME_TYPES.has(mime)) return true;
  return TEXT_EXTENSIONS.has(getLowerExtension(fileName));
}

export function isSupportedAIDocument(
  mimetype?: string | null,
  fileName?: string | null,
): boolean {
  return isPdfDocument(mimetype, fileName) || isTextDocument(mimetype, fileName);
}

export interface ExtractedDocument {
  text: string;
  truncated: boolean;
  pageCount?: number;
}

export async function extractTextFromDocumentBuffer(
  buffer: Buffer,
  mimetype?: string | null,
  fileName?: string | null,
): Promise<ExtractedDocument | null> {
  if (!buffer.length || buffer.length > MAX_AI_DOCUMENT_BYTES) {
    return null;
  }

  let rawText = "";
  let pageCount: number | undefined;

  if (isPdfDocument(mimetype, fileName)) {
    const result = await extractText(new Uint8Array(buffer), {
      mergePages: true,
    });
    pageCount = result.totalPages;
    rawText = Array.isArray(result.text) ? result.text.join("\n\n") : result.text;
  } else if (isTextDocument(mimetype, fileName)) {
    rawText = buffer.toString("utf-8");
  } else {
    return null;
  }

  const cleaned = rawText.replace(/\u0000/g, "").trim();
  if (!cleaned) return null;

  if (cleaned.length > MAX_AI_DOCUMENT_CHARS) {
    return {
      text:
        cleaned.slice(0, MAX_AI_DOCUMENT_CHARS) +
        `\n\n[... isi dokumen dipotong karena melebihi batas ${MAX_AI_DOCUMENT_CHARS.toLocaleString("id-ID")} karakter]`,
      truncated: true,
      pageCount,
    };
  }

  return {
    text: cleaned,
    truncated: false,
    pageCount,
  };
}
