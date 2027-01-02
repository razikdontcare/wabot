import { describe, expect, it } from "bun:test";
import sharp from "sharp";
import { buildMediaMessageContent } from "../src/shared/utils/mediaHelper.js";
import { send_chat_media } from "../src/shared/utils/ai_tools.js";
import type { AnyMessageContent } from "baileys";
import type { WebSocketInfo } from "../src/shared/types/types.js";

describe("Feature C: Document previewImage and pageCount (Baileys 7.4.0)", () => {
  it("attaches previewImage and pageCount on document messages only when valid", async () => {
    const preview = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    const payload = buildMediaMessageContent({
      type: "document",
      media: Buffer.from("%PDF-1.4"),
      mimetype: "application/pdf",
      fileName: "laporan.pdf",
      caption: "Laporan",
      previewImage: preview,
      pageCount: 12,
    }) as Record<string, unknown>;

    expect(payload.document).toBeInstanceOf(Buffer);
    expect(payload.fileName).toBe("laporan.pdf");
    expect(payload.previewImage).toBe(preview);
    expect(payload.pageCount).toBe(12);
  });

  it("omits pageCount when zero or negative", () => {
    const payload = buildMediaMessageContent({
      type: "document",
      media: { url: "https://example.com/doc.pdf" },
      mimetype: "application/pdf",
      pageCount: 0,
    }) as Record<string, unknown>;

    expect("pageCount" in payload).toBe(false);
    expect("previewImage" in payload).toBe(false);
  });

  it("send_chat_media reuses image document buffer as previewImage automatically", async () => {
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    const dataUrl = `data:image/png;base64,${png.toString("base64")}`;

    let sentPayload: AnyMessageContent | undefined;
    const sock = {
      sendMessage: async (_jid: string, content: AnyMessageContent) => {
        sentPayload = content;
        return { key: { id: "doc-1" } };
      },
    } as unknown as WebSocketInfo;

    await send_chat_media(
      {
        mediaType: "document",
        dataUrl,
        mimetype: "image/png",
        fileName: "diagram.png",
        caption: "Lossless diagram",
      },
      { jid: "123@s.whatsapp.net", sock, msg: {} },
    );

    const record = sentPayload as Record<string, unknown>;
    expect(record.mimetype).toBe("image/png");
    expect(record.previewImage).toBeInstanceOf(Buffer);
    expect(Buffer.compare(record.previewImage as Buffer, png)).toBe(0);
  });

  it("rejects non-http(s) previewImageUrl in send_chat_media", async () => {
    const sock = {
      sendMessage: async () => ({ key: { id: "doc-2" } }),
    } as unknown as WebSocketInfo;

    await expect(
      send_chat_media(
        {
          mediaType: "document",
          dataUrl: "data:application/pdf;base64,JVBERi0xLjQ=",
          mimetype: "application/pdf",
          previewImageUrl: "file:///etc/passwd",
        },
        { jid: "123@s.whatsapp.net", sock, msg: {} },
      ),
    ).rejects.toThrow("http/https");
  });
});
