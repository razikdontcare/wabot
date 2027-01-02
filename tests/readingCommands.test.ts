import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as ai from "ai";
import * as mongo from "../src/infrastructure/config/mongo.js";
import * as media from "../src/shared/utils/mediaHelper.js";
import * as tools from "../src/shared/utils/ai_tools.js";
import { TldrCommand } from "../src/app/commands/TldrCommand.js";
import { AIProviderRouterService } from "../src/domain/services/AIProviderRouterService.js";
import { buildConversationSessionKey } from "../src/domain/services/AIConversationService.js";
import { clearSources, recentSources, searchSource } from "../src/shared/utils/readingSources.js";
import { isTrackedAIMessageId } from "../src/shared/utils/aiReplyTracker.js";

const user = "628223@s.whatsapp.net";
const key = buildConversationSessionKey(user, user);

afterEach(() => {
  mock.restore();
  clearSources(key);
});

it("summarizes an entire quoted document before making citations available to AI follow-ups", async () => {
  const body = "Biaya pengujian perangkat tahun ini naik. ".repeat(950) + "\nHasil penutup: UMKM Nanas.";
  const download = spyOn(media, "downloadMediaFromMessageOrQuote").mockResolvedValue({
    kind: "document", mimetype: "text/plain", fileName: "riset.txt",
    buffer: Buffer.from(body), isQuoted: true,
  });
  spyOn(mongo, "getMongoClient").mockRejectedValue(new Error("offline"));
  spyOn(AIProviderRouterService.getInstance(), "getRoutedModel")
    .mockReturnValue({ model: "fixture" } as any);
  const complete = spyOn(ai, "generateText").mockImplementation(async ({ prompt }: any) => ({
    text: prompt.includes("UMKM Nanas") ? "Penutup UMKM Nanas [bagian 27]" : "Biaya [bagian 1]",
  }) as any);
  const sendMessage = mock(async (_jid: string, _message: { text: string }) => ({ key: { id: "reading-tldr" } }));
  const sock = { sendMessage } as any;
  const command = new TldrCommand();
  await command.handleCommand([], user, user, sock, {} as any, { key: {} });
  expect(complete.mock.calls.length).toBeGreaterThan(2);
  const last = JSON.parse(complete.mock.calls.at(-1)![0].prompt as string);
  expect(Object.values(last).join(" ")).toContain("Penutup UMKM Nanas");
  expect(sendMessage.mock.calls[0][1].text).toContain("Penutup UMKM Nanas");
  expect(searchSource(recentSources(key)[0], "Nanas")).toContain("Hasil penutup");
  expect(isTrackedAIMessageId("reading-tldr")).toBe(true);

  download.mockResolvedValue(null);
  const url = "https://example.org/read";
  const clean = spyOn(tools, "web_fetch").mockImplementation(async (_url, _opts, onArticle) => {
    onArticle?.({ url, title: "Hasil survei", content: body });
    return body;
  });
  await command.handleCommand([url], user, user, sock, {} as any, { key: {} });
  expect(clean).toHaveBeenCalledTimes(1);
  expect(recentSources(key)[0].name).toContain(url);
  expect(sendMessage.mock.calls.at(-1)![1].text).toContain(url);
});
