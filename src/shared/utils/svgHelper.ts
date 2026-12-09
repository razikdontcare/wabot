import sharp from "sharp";

export const SANS_FONT_STACK =
  "'DejaVu Sans', 'Noto Color Emoji', Arial, Helvetica, sans-serif";
export const MONO_FONT_STACK =
  "'DejaVu Sans Mono', 'Noto Color Emoji', 'Courier New', Courier, monospace";

export function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Wraps text into lines of at most `maxCharsPerLine` characters, respecting
 * existing newlines and breaking long words gracefully.
 */
export function wrapTextLines(
  text: string,
  maxCharsPerLine: number,
  maxLines = 40,
): string[] {
  const result: string[] = [];
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");

  for (const para of paragraphs) {
    if (result.length >= maxLines) break;
    const trimmed = para.trimEnd();
    if (!trimmed) {
      result.push("");
      continue;
    }

    const words = trimmed.split(/\s+/);
    let current = "";

    for (const word of words) {
      if (result.length >= maxLines) break;

      if (word.length > maxCharsPerLine) {
        if (current) {
          result.push(current);
          current = "";
        }
        for (let i = 0; i < word.length; i += maxCharsPerLine) {
          if (result.length >= maxLines) break;
          const chunk = word.slice(i, i + maxCharsPerLine);
          if (i + maxCharsPerLine < word.length) {
            result.push(chunk);
          } else {
            current = chunk;
          }
        }
        continue;
      }

      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxCharsPerLine) {
        current += ` ${word}`;
      } else {
        result.push(current);
        current = word;
      }
    }

    if (current && result.length < maxLines) {
      result.push(current);
    }
  }

  return result;
}

export async function renderSvgToPng(
  svg: string,
  density = 144,
): Promise<Buffer> {
  return sharp(Buffer.from(svg, "utf-8"), { density }).png().toBuffer();
}
