import { extractText } from "unpdf";
import { unzipSync, zipSync } from "fflate";
import mammoth from "mammoth";
import { createSource, type ReadingSource } from "./readingSources.js";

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

function isDocxDocument(mime?: string | null, name?: string | null): boolean {
  return getLowerExtension(name) === ".docx" ||
    mime?.split(";")[0].trim().toLowerCase() ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}

export function isSupportedAIDocument(
  mimetype?: string | null,
  fileName?: string | null,
): boolean {
  return isPdfDocument(mimetype, fileName) ||
    isDocxDocument(mimetype, fileName) ||
    isTextDocument(mimetype, fileName);
}

export interface ExtractedDocument {
  text: string;
  truncated: boolean;
  pageCount?: number;
}

export async function readDocument(
  buffer: Buffer,
  mimetype?: string | null,
  fileName?: string | null,
): Promise<ReadingSource | null> {
  if (!buffer.length || buffer.length > MAX_AI_DOCUMENT_BYTES) {
    return null;
  }

  const name = fileName?.trim() || "Dokumen";
  if (isPdfDocument(mimetype, fileName)) {
    const result = await extractText(new Uint8Array(buffer), {
      mergePages: false,
    });
    return createSource(name, result.text, true);
  }
  if (isDocxDocument(mimetype, fileName)) {
    // Keep the Word body only. Embedded media and external relationships aren't needed.
    const xml = unzipSync(buffer, {
      filter(entry) {
        if (entry.name !== "word/document.xml") return false;
        if (entry.originalSize > 8 * 1024 * 1024) {
          throw new Error("Isi DOCX terlalu besar. Kirim per bab.");
        }
        return true;
      },
    });
    if (!xml["word/document.xml"]?.length) throw new Error("Berkas DOCX tidak valid.");
    const result = await mammoth.extractRawText({
      buffer: Buffer.from(zipSync(xml, { level: 0 })),
    });
    return createSource(name, [result.value]);
  }
  if (!isTextDocument(mimetype, fileName)) return null;
  return createSource(name, [buffer.toString("utf-8")]);
}

// Compatibility preview for callers that need a single short string.
export async function extractTextFromDocumentBuffer(
  buffer: Buffer,
  mimetype?: string | null,
  fileName?: string | null,
): Promise<ExtractedDocument | null> {
  const source = await readDocument(buffer, mimetype, fileName);
  if (!source) return null;
  const { pageCount } = source;
  const cleaned = source.passages.map((p) => p.text).join("\n\n");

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
