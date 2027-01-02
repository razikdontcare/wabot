import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import * as ai from "ai";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { strToU8, zipSync } from "fflate";
import { extractArticle } from "../src/shared/utils/articleExtractor.js";
import { readDocument, isSupportedAIDocument } from "../src/shared/utils/documentExtractor.js";
import {
  clearSources,
  compareSources,
  createSource,
  fullSourceContext,
  prepareSource,
  recentSources,
  rememberSource,
  searchSource,
} from "../src/shared/utils/readingSources.js";

function wordFile(paragraphs: string[]): Buffer {
  const body = paragraphs.map((value) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`).join("");
  return Buffer.from(zipSync({
    "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "word/media/unused.png": new Uint8Array(100),
  }));
}

describe("Nexa source reading", () => {
  afterEach(() => {
    mock.restore();
    clearSources("dm:a");
    clearSources("grup:a");
  });

  it("keeps physical PDF page numbers past blank pages and searches the end", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage().drawText("Pendahuluan", { font, x: 30, y: 400 });
    pdf.addPage();
    pdf.addPage().drawText("Kesimpulan: sampel eksperimen 317.", { font, x: 30, y: 400 });
    const source = await readDocument(Buffer.from(await pdf.save()), "application/pdf", "riset.pdf");
    expect(source?.pageCount).toBe(3);
    expect(searchSource(source!, "sampel")).toContain("[hlm. 3]");
    expect(searchSource(source!, "halaman 3")).toContain("317");
    expect(searchSource(source!, "hlm. 2")).not.toContain("317");
    expect(searchSource(source!, "page 7")).not.toContain("Pendahuluan");
  });

  it("finds terms after 15k, handles typos and does not put the entire file in Q&A", async () => {
    const source = createSource("A.md", [
      "Biaya perjalanan lintas kota. ".repeat(850) + "\nBatas pengajuan penggantian 31 Oktober.",
    ]);
    const evidence = await prepareSource(
      { source, question: "kapan pengajuan pengantian ditutup?" },
      "mock", AbortSignal.timeout(10_000),
    );
    expect(evidence).toContain("31 Oktober");
    expect(evidence).toContain("[bagian ");
    expect(evidence).not.toContain("lintas kota. ".repeat(200));
    expect(searchSource(source, "pengiuranxyz")).not.toContain("Oktober");
  });

  it("summarizes all batches, including the last, and fails if one result is empty", async () => {
    const generate = spyOn(ai, "generateText").mockImplementation(async ({ prompt }: any) =>
      ({ text: prompt.includes("PENUTUP") ? "[bagian akhir] PENUTUP" : "[bagian 1] awal" }) as any);
    const source = createSource("tesis", ["Pendahuluan. ".repeat(3_000) + "PENUTUP"]);
    const result = await fullSourceContext(source, "mock", AbortSignal.timeout(4_000));
    expect(generate.mock.calls.length).toBeGreaterThan(1);
    expect(result).toContain("PENUTUP");
    expect(generate.mock.calls[0][0].prompt).toContain("[bagian 1]");
    generate.mockResolvedValueOnce({ text: "" } as any);
    expect(fullSourceContext(source, "mock", AbortSignal.timeout(4_000))).rejects.toThrow();
  });

  it("extracts real DOCX text and displays additions/removals with version labels", async () => {
    const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(isSupportedAIDocument(mime)).toBe(true);
    const a = await readDocument(wordFile(["Bab I", "Biaya Rp400.", "Lokasi Bandung."]), mime, "awal.docx");
    const b = await readDocument(wordFile(["Bab I", "Biaya Rp600.", "Lokasi Bandung."]), "", "baru.DOCX");
    const diff = compareSources(a!, b!);
    expect(diff).toContain("awal.docx");
    expect(diff).toContain("baru.DOCX");
    expect(diff).toContain("− Lama [bagian 1]: Biaya Rp400.");
    expect(diff).toContain("+ Baru [bagian 1]: Biaya Rp600.");
    expect(diff).not.toContain("Lokasi Bandung.");
    expect(compareSources(a!, a!)).toContain("Tidak ada");
    expect(readDocument(Buffer.from("invalid"), "", "bad.docx")).rejects.toThrow();
  });

  it("reads the main article, strips navigation and falls back for small pages", async () => {
    const html = `<html><head><title>Riset kampus</title></head><body>
      <nav>Daftar akun</nav><article><h1>Studi lapangan</h1>
      <p>${"Temuan survei lapangan di enam kota menunjukkan perbedaan pola belajar. ".repeat(8)}</p>
      <h2>Kesimpulan</h2><p>Kode unik hasil akhir 93817.</p></article>
      <footer>Menu lain</footer><script>alert(1)</script></body></html>`;
    const result = await extractArticle(html, "https://example.org/a");
    expect(result.content).toContain("93817");
    expect(result.content).not.toMatch(/Daftar akun|Menu lain|alert\(1\)/);
    expect(result.url).toBe("https://example.org/a");
    const short = await extractArticle("<main>singkat</main>", result.url);
    expect(short.content).toBe("singkat");
  });

  it("isolates sources by sender and chat and expires cached revisions", () => {
    const original = createSource("a.txt", ["awal"]);
    const revision = createSource("a.txt", ["revisi"]);
    rememberSource("dm:a", original);
    rememberSource("dm:a", revision);
    rememberSource("dm:a", createSource("a.txt", ["revisi"]));
    expect(recentSources("dm:a")).toEqual([revision, original]);
    expect(recentSources("grup:a")).toEqual([]);
    expect(recentSources("dm:b")).toEqual([]);
    clearSources("dm:a");
    expect(recentSources("dm:a")).toEqual([]);
    rememberSource("grup:a", original);
    spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
    expect(recentSources("grup:a")).toEqual([]);
  });
});
