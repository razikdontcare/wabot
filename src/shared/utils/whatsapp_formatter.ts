/**
 * Formats standard Markdown text into WhatsApp-compatible styling.
 * WhatsApp supports:
 * - *bold*
 * - _italic_
 * - ~strikethrough~
 * - `inline code` and ```code blocks```
 * - Native blockquotes (using > prefix)
 *
 * Preserves fenced code blocks and inline code verbatim so identifiers like
 * `foo_bar` or math like `a * b * c` are never mangled, and converts Markdown
 * tables into compact mobile-friendly lines.
 */
export function formatResponseForWhatsApp(text: string): string {
  if (!text) return "";

  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];

  // 0. Protect fenced code blocks first (strip optional language tag right after ```)
  let formatted = text.replace(/```[^\n`]*\n([\s\S]*?)```/g, (_match, body: string) => {
    const token = `:::WA_CODEBLOCK_${codeBlocks.length}:::`;
    codeBlocks.push(`\`\`\`\n${body.replace(/\n$/, "")}\n\`\`\``);
    return token;
  });

  // Also protect single-line triple-backtick spans (```code```)
  formatted = formatted.replace(/```([^`\n]+)```/g, (_match, body: string) => {
    const token = `:::WA_CODEBLOCK_${codeBlocks.length}:::`;
    codeBlocks.push(`\`\`\`${body}\`\`\``);
    return token;
  });

  // Protect inline code (`code`)
  formatted = formatted.replace(/`([^`\n]+)`/g, (match) => {
    const token = `:::WA_INLINECODE_${inlineCodes.length}:::`;
    inlineCodes.push(match);
    return token;
  });

  // 1. Convert Markdown tables into mobile-friendly bullet rows
  formatted = convertMarkdownTables(formatted);

  // 2. Clean up list points first (standardize bullet points to simple dashes)
  // Done before bold/italic so list asterisks are not treated as italic.
  formatted = formatted.replace(/^\s*[*+]\s+/gm, "- ");

  // 3. Convert headers (# Header) to temporary bold uppercase placeholders
  formatted = formatted.replace(/^(#{1,6})\s+(.+)$/gm, (_match, _hashes, headerText: string) => {
    return `:::BSTART:::${headerText.trim().toUpperCase()}:::BEND:::`;
  });

  // 4. Convert nested bold + italic (***text*** or **_text_**) to temporary placeholders
  formatted = formatted.replace(/\*\*\*([^*]+)\*\*\*/g, ":::BISTART:::$1:::BIEND:::");
  formatted = formatted.replace(/\*\*_([^_]+)_\*\*/g, ":::BISTART:::$1:::BIEND:::");

  // 5. Convert standard markdown bold (**text** or __text__) to temporary placeholders
  formatted = formatted.replace(/\*\*([^*]+)\*\//g, ":::BSTART:::$1:::BEND:::");
  formatted = formatted.replace(/\*\*([^*]+)\*\*/g, ":::BSTART:::$1:::BEND:::");
  formatted = formatted.replace(/__([^_]+)__/g, ":::BSTART:::$1:::BEND:::");

  // Note: Do NOT convert single-asterisk *text* to italic (_text_).
  // Both WhatsApp users (!announce) and our AI system prompts use *text* for
  // WhatsApp bold and _text_ for italic, so single *text* must stay bold.

  // 6. Convert strikethrough (~~text~~) to WhatsApp (~text~)
  formatted = formatted.replace(/~~([^~\n]+)~~/g, "~$1~");

  // 8. Replace image markdown ![Alt](URL) with (Image: Alt - URL)
  formatted = formatted.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, url: string) => {
    return alt ? `(Image: ${alt} - ${url})` : `(Image: ${url})`;
  });

  // 9. Replace Markdown links [Label](URL) with Label (URL)
  formatted = formatted.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)");

  // 10. Clean up horizontal rules (---) to line separators
  formatted = formatted.replace(/^\s*---+\s*$/gm, "────────────────");

  // 10. Convert all placeholders to final WhatsApp styling
  formatted = formatted.replace(/:::BISTART:::/g, "*_");
  formatted = formatted.replace(/:::BIEND:::/g, "_*");
  formatted = formatted.replace(/:::BSTART:::/g, "*");
  formatted = formatted.replace(/:::BEND:::/g, "*");

  // 12. Restore inline code and fenced code blocks verbatim
  formatted = formatted.replace(/:::WA_INLINECODE_(\d+):::/g, (_m, idx) => inlineCodes[Number(idx)] ?? "");
  formatted = formatted.replace(/:::WA_CODEBLOCK_(\d+):::/g, (_m, idx) => codeBlocks[Number(idx)] ?? "");

  return formatted.trim();
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparatorRow(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function convertMarkdownTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const headerLine = lines[i];
    const separatorLine = lines[i + 1];

    if (
      headerLine.includes("|") &&
      separatorLine &&
      separatorLine.includes("|") &&
      isTableSeparatorRow(separatorLine)
    ) {
      const headers = splitTableRow(headerLine);
      i += 2; // Skip header + separator

      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      i--; // Loop will increment

      if (rows.length > 0) {
        for (const row of rows) {
          const pairs = headers
            .map((header, idx) => {
              const value = row[idx] ?? "";
              if (!header && !value) return "";
              return header ? `:::BSTART:::${header}:::BEND:::: ${value}` : value;
            })
            .filter(Boolean);

          if (pairs.length > 0) {
            out.push(`- ${pairs.join(" · ")}`);
          }
        }
        continue;
      }
    }

    out.push(headerLine);
  }

  return out.join("\n");
}

/**
 * Splits a long WhatsApp message into chunks that stay within WhatsApp's safe
 * character limit, preferring paragraph/line boundaries and keeping fenced
 * code blocks balanced across chunks.
 */
export function splitWhatsAppMessage(
  text: string,
  maxLength: number = 3500,
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLength) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;
  let inCodeBlock: boolean = false;

  while (remaining.length > 0) {
    const prefix = inCodeBlock ? "```\n" : "";
    const budget = Math.max(200, maxLength - prefix.length - 8);

    if (remaining.length <= budget) {
      chunks.push((prefix + remaining).trim());
      break;
    }

    const slice = remaining.slice(0, budget);
    let splitAt = slice.lastIndexOf("\n\n");
    if (splitAt < budget * 0.4) {
      splitAt = slice.lastIndexOf("\n");
    }
    if (splitAt < budget * 0.4) {
      splitAt = slice.lastIndexOf(" ");
    }
    if (splitAt <= 0) {
      splitAt = budget;
    }

    const part = remaining.slice(0, splitAt).trimEnd();
    const fenceCount = (part.match(/```/g) || []).length;
    const stillInCode: boolean = fenceCount % 2 === 1 ? !inCodeBlock : inCodeBlock;

    const suffix = stillInCode ? "\n```" : "";
    chunks.push((prefix + part + suffix).trim());

    inCodeBlock = stillInCode;
    remaining = remaining.slice(splitAt).trimStart();
  }

  return chunks.filter(Boolean);
}
