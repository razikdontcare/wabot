import { afterEach, describe, expect, it } from "bun:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  clearTrackedAIMessagesForTests,
  isTrackedAIMessageId,
  trackAIMessageId,
} from "../src/shared/utils/aiReplyTracker.js";
import {
  extractTextFromDocumentBuffer,
  isSupportedAIDocument,
  MAX_AI_DOCUMENT_BYTES,
  MAX_AI_DOCUMENT_CHARS,
} from "../src/shared/utils/documentExtractor.js";
import { buildConversationSessionKey } from "../src/domain/services/AIConversationService.js";

describe("AI UX helpers", () => {
  afterEach(() => {
    clearTrackedAIMessagesForTests();
  });

  it("tracks and matches AI-sent message IDs for reply-to-bot continuation", () => {
    expect(isTrackedAIMessageId("msg-1")).toBe(false);
    trackAIMessageId("msg-1");
    expect(isTrackedAIMessageId("msg-1")).toBe(true);
    expect(isTrackedAIMessageId("msg-other")).toBe(false);
  });

  it("builds distinct conversation session keys for DM vs groups", () => {
    const dmKey = buildConversationSessionKey("62812@s.whatsapp.net", "62812@s.whatsapp.net");
    const groupKey = buildConversationSessionKey("120363@g.us", "62812@s.whatsapp.net");
    expect(dmKey).not.toBe(groupKey);
  });

  it("extracts text from code/text files, truncates oversized text, and rejects >2MB files", async () => {
    expect(isSupportedAIDocument("text/plain", "notes.txt")).toBe(true);
    expect(isSupportedAIDocument("application/octet-stream", "index.ts")).toBe(true);
    expect(isSupportedAIDocument("application/pdf", "doc.pdf")).toBe(true);
    expect(isSupportedAIDocument("application/zip", "archive.zip")).toBe(false);

    const short = await extractTextFromDocumentBuffer(
      Buffer.from("hello world"),
      "text/plain",
      "hello.txt",
    );
    expect(short).toEqual({ text: "hello world", truncated: false, pageCount: undefined });

    const longText = "a".repeat(MAX_AI_DOCUMENT_CHARS + 500);
    const truncated = await extractTextFromDocumentBuffer(
      Buffer.from(longText),
      "text/plain",
      "big.txt",
    );
    expect(truncated?.truncated).toBe(true);
    expect(truncated?.text).toContain("dipotong");

    const tooBig = await extractTextFromDocumentBuffer(
      Buffer.alloc(MAX_AI_DOCUMENT_BYTES + 1, 65),
      "text/plain",
      "huge.txt",
    );
    expect(tooBig).toBeNull();
  });

  it("extracts text from a real PDF buffer using unpdf", async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([400, 200]);
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    page.drawText("Ringkasan Dokumen PDF Nexa", { x: 20, y: 120, size: 16, font });
    const pdfBytes = Buffer.from(await pdfDoc.save());

    const extracted = await extractTextFromDocumentBuffer(
      pdfBytes,
      "application/pdf",
      "sample.pdf",
    );
    expect(extracted).not.toBeNull();
    expect(extracted?.pageCount).toBe(1);
    expect(extracted?.text).toContain("Ringkasan Dokumen PDF Nexa");
  });
});
