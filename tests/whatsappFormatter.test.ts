import { describe, expect, it } from "bun:test";
import {
  formatResponseForWhatsApp,
  splitWhatsAppMessage,
} from "../src/shared/utils/whatsapp_formatter.js";

describe("whatsapp_formatter", () => {
  it("preserves fenced code blocks and inline code without mangling underscores or asterisks", () => {
    const input = [
      "Gunakan `user_id_list` dan **bold** di luar kode.",
      "```ts",
      "const total_price = a * b * c;",
      "const md = '**not_bold**';",
      "```",
    ].join("\n");

    const output = formatResponseForWhatsApp(input);
    expect(output).toContain("`user_id_list`");
    expect(output).toContain("*bold*");
    expect(output).toContain("const total_price = a * b * c;");
    expect(output).toContain("const md = '**not_bold**';");
    expect(output).not.toContain("const md = '*not_bold*';");
  });

  it("keeps WhatsApp *bold* as bold (not italic) and converts Markdown **bold** idempotently", () => {
    const waText = "📢 *UPDATE BESAR!* Pakai _italic_ dan **markdown bold** serta ***bold italic***.";
    const once = formatResponseForWhatsApp(waText);
    expect(once).toBe(
      "📢 *UPDATE BESAR!* Pakai _italic_ dan *markdown bold* serta *_bold italic_*.",
    );
    expect(formatResponseForWhatsApp(once)).toBe(once);
  });

  it("converts Markdown tables into mobile-friendly bullet rows", () => {
    const input = [
      "| Model | Status |",
      "| --- | --- |",
      "| GLM | Default |",
      "| DeepSeek | Alternatif |",
    ].join("\n");

    const output = formatResponseForWhatsApp(input);
    expect(output).toBe(
      "- *Model*: GLM · *Status*: Default\n- *Model*: DeepSeek · *Status*: Alternatif",
    );
  });

  it("splits long messages cleanly and keeps code blocks balanced across chunks", () => {
    const codeLines = Array.from(
      { length: 80 },
      (_, idx) => `console.log("line_${idx}_payload_text_here");`,
    ).join("\n");
    const longCode = `\`\`\`\n${codeLines}\n\`\`\``;

    const chunks = splitWhatsAppMessage(longCode, 600);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(620);
      const fenceCount = (chunk.match(/```/g) || []).length;
      expect(fenceCount % 2).toBe(0);
    }
  });
});
