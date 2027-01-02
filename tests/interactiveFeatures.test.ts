import { beforeEach, describe, expect, it } from "bun:test";
import type { AnyMessageContent } from "baileys";
import {
  normalizeInteractiveTap,
  sendInteractiveForm,
  sendListMessage,
  sendOfferCard,
  sendReplyButtons,
  truncateLabel,
} from "../src/shared/utils/interactiveHelper.js";
import {
  buildCommandFromFormAnswers,
  clearInteractiveRouterStateForTests,
  handleInteractiveResponse,
  registerMcpConfirmation,
  registerPendingForm,
} from "../src/app/handlers/interactiveRouter.js";
import {
  parseFreeGamesEndDate,
  sendFreeGameOffer,
} from "../src/domain/services/FreeGamesFormatter.js";
import { clearPendingConfirmations } from "../src/infrastructure/mcp/McpToolService.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";
import type { CommandHandler } from "../src/app/handlers/CommandHandler.js";

function createFakeSock(failFirst = false) {
  const sent: AnyMessageContent[] = [];
  let calls = 0;
  const sock = {
    sendMessage: async (_jid: string, content: AnyMessageContent) => {
      calls++;
      if (failFirst && calls === 1) {
        throw new Error("Simulated interactive rejection");
      }
      sent.push(content);
      return { key: { id: `msg-${calls}` } };
    },
  } as unknown as WebSocketInfo;
  return { sock, sent };
}

describe("Features B & D: Interactive helpers, router, forms, and offer cards", () => {
  beforeEach(() => {
    clearInteractiveRouterStateForTests();
    clearPendingConfirmations("chat:user");
  });

  it("caps replyButtons to 3 items and falls back to plain text on send error", async () => {
    const { sock, sent } = createFakeSock(true);
    await sendReplyButtons(sock, "123@g.us", {
      body: "Pilih aksi",
      buttons: [
        { id: "a", text: "Satu sangat panjang sekali labelnya" },
        { id: "b", text: "Dua" },
        { id: "c", text: "Tiga" },
        { id: "d", text: "Empat (dipotong)" },
      ],
      fallbackText: "Fallback teks",
    });

    expect(sent).toEqual([{ text: "Fallback teks" }]);

    const ok = createFakeSock(false);
    await sendReplyButtons(ok.sock, "123@g.us", {
      body: "Pilih",
      buttons: [
        { id: "1", text: truncateLabel("Satu sangat panjang sekali labelnya", 30) },
        { id: "2", text: "Dua" },
        { id: "3", text: "Tiga" },
        { id: "4", text: "Empat" },
      ],
    });
    const payload = ok.sent[0] as { replyButtons: { buttons: Array<{ id: string; text: string }> } };
    expect(payload.replyButtons.buttons).toHaveLength(3);
    expect(payload.replyButtons.buttons[0].text.length).toBeLessThanOrEqual(20);
  });

  it("sends list messages and forms with safe limits and plain-text fallback", async () => {
    const { sock, sent } = createFakeSock(false);
    await sendListMessage(sock, "123@g.us", {
      body: "Menu utama",
      buttonText: "Buka Daftar Menu Panjang",
      sections: [
        {
          title: "Kategori",
          rows: Array.from({ length: 12 }, (_, i) => ({
            id: `cmd:help item${i}`,
            title: `Item ${i}`,
          })),
        },
      ],
    });
    const listPayload = sent[0] as { list: { sections: Array<{ rows: unknown[] }>; buttonText: string } };
    expect(listPayload.list.sections[0].rows).toHaveLength(10);
    expect(listPayload.list.buttonText.length).toBeLessThanOrEqual(20);

    await sendInteractiveForm(sock, "123@g.us", {
      body: "Isi form",
      form: {
        button: "Mulai",
        steps: [
          {
            type: "pills",
            id: "mode",
            label: "Mode",
            options: [{ id: "solo", title: "Solo" }],
          },
        ],
      },
    });
    expect("interactive" in (sent[1] as object)).toBe(true);
  });

  it("sends offer cards with future expiration in ms and omits past expiration", async () => {
    const { sock, sent } = createFakeSock(false);
    const future = new Date(Date.now() + 3600_000);
    await sendOfferCard(sock, "123@s.whatsapp.net", {
      offerTitle: "Game Diskon 90%",
      body: "Promo terbatas",
      copyCode: "https://example.com/deal",
      expiresAt: future,
    });

    const first = sent[0] as {
      interactive: { nativeFlow: { limitedTimeOffer: { expirationTime?: number; copyCode?: string } } };
    };
    expect(first.interactive.nativeFlow.limitedTimeOffer.expirationTime).toBe(future.getTime());
    expect(first.interactive.nativeFlow.limitedTimeOffer.copyCode).toBe("https://example.com/deal");

    const past = new Date(Date.now() - 3600_000);
    await sendOfferCard(sock, "123@s.whatsapp.net", {
      offerTitle: "Expired",
      body: "Sudah lewat",
      copyCode: "CODE",
      expiresAt: past,
    });
    const second = sent[1] as {
      interactive: { nativeFlow: { limitedTimeOffer: { expirationTime?: number } } };
    };
    expect(second.interactive.nativeFlow.limitedTimeOffer.expirationTime).toBeUndefined();
  });

  it("parses GamerPower UTC dates and sends free game offer card", async () => {
    const parsed = parseFreeGamesEndDate("2027-01-10 23:59:59");
    expect(parsed?.toISOString()).toBe("2027-01-10T23:59:59.000Z");
    expect(parseFreeGamesEndDate("N/A")).toBeNull();

    const { sock, sent } = createFakeSock(false);
    await sendFreeGameOffer(
      sock,
      "g@g.us",
      {
        id: 1,
        title: "Test Game",
        worth: "$19.99",
        platforms: "Steam",
        type: "Game",
        end_date: "2027-01-10 23:59:59",
        open_giveaway_url: "https://example.com/go",
      } as never,
      "https://store.example.com/free",
      { includeOptOutHint: true },
    );
    expect("interactive" in (sent[0] as object)).toBe(true);
  });

  it("normalizes interactive responses and routes cmd: safely through CommandHandler", async () => {
    const handled: string[] = [];
    const fakeHandler = {
      handleCommand: async (text: string) => {
        handled.push(text);
      },
    } as unknown as CommandHandler;
    const { sock } = createFakeSock(false);

    const buttonMsg = {
      key: { remoteJid: "g@g.us", id: "b1" },
      message: {
        templateButtonReplyMessage: {
          selectedId: "cmd:rpg 1",
          selectedDisplayText: "1. Utara",
        },
      },
    };
    expect(normalizeInteractiveTap(buttonMsg)?.kind).toBe("button");
    expect(
      await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "u1@s.whatsapp.net", buttonMsg),
    ).toBe(true);
    expect(handled[0]?.endsWith("rpg 1")).toBe(true);

    // Reject newline-injected payloads
    const evilMsg = {
      key: { remoteJid: "g@g.us", id: "b2" },
      message: {
        templateButtonReplyMessage: {
          selectedId: "cmd:help\nevil",
          selectedDisplayText: "Evil",
        },
      },
    };
    expect(
      await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "u1@s.whatsapp.net", evilMsg),
    ).toBe(true);
    expect(handled).toHaveLength(1);
  });

  it("enforces owner+chat binding and single-use tokens for MCP confirmations", async () => {
    const handled: string[] = [];
    const fakeHandler = {
      handleCommand: async (text: string) => {
        handled.push(text);
      },
    } as unknown as CommandHandler;
    const { sock, sent } = createFakeSock(false);

    const token = registerMcpConfirmation({
      sessionKey: "g@g.us:u1@s.whatsapp.net",
      jid: "g@g.us",
      userIds: ["u1@s.whatsapp.net", "911@lid"],
      toolNames: ["pose_delete_order"],
    });

    const tapMsg = {
      key: { remoteJid: "g@g.us", id: "t1" },
      message: {
        templateButtonReplyMessage: {
          selectedId: `mcp:approve:${token}`,
          selectedDisplayText: "Setujui",
        },
      },
    };

    // Another user cannot approve
    await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "stranger@s.whatsapp.net", tapMsg);
    expect(handled).toHaveLength(0);
    expect(String((sent[0] as { text: string }).text)).toContain("Hanya pengguna");

    // Wrong chat cannot approve
    await handleInteractiveResponse(fakeHandler, sock, "other@g.us", "u1@s.whatsapp.net", tapMsg);
    expect(handled).toHaveLength(0);

    // Linked LID owner CAN approve once
    await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "911@lid", tapMsg);
    expect(handled).toHaveLength(1);
    expect(handled[0]).toContain("setujui");

    // Second tap is rejected (single-use)
    await handleInteractiveResponse(fakeHandler, sock, "g@g.us", "u1@s.whatsapp.net", tapMsg);
    expect(handled).toHaveLength(1);
  });

  it("translates interactive form answers to commands for RPG, Remind, and TIX", async () => {
    expect(
      buildCommandFromFormAnswers("rpg_setup", {
        mode: "solo",
        archetype: "dukun",
        hero_name: "Arga",
      }),
    ).toBe("rpg mulai solo dukun Arga");
    expect(
      buildCommandFromFormAnswers("remind_create", {
        time_preset: "besok pagi",
        delivery: "native",
        message: "Kirim laporan",
      }),
    ).toBe("remind --native besok pagi | Kirim laporan");
    expect(
      buildCommandFromFormAnswers("tix_search", {
        city: "bandung",
        view: "katalog",
        date: "besok",
      }),
    ).toBe("tix katalog @bandung besok");

    const handled: string[] = [];
    const fakeHandler = {
      handleCommand: async (text: string) => {
        handled.push(text);
      },
    } as unknown as CommandHandler;
    const { sock } = createFakeSock(false);

    registerPendingForm({
      kind: "tix_search",
      jid: "u1@s.whatsapp.net",
      userIds: ["u1@s.whatsapp.net"],
    });
    const formReply = {
      key: { remoteJid: "u1@s.whatsapp.net", id: "f1" },
      message: {
        interactiveResponseMessage: {
          nativeFlowResponseMessage: {
            name: "form_message",
            paramsJson: JSON.stringify({
              city: "surabaya",
              view: "film",
              date: "today",
            }),
          },
        },
      },
    };
    expect(
      await handleInteractiveResponse(fakeHandler, sock, "u1@s.whatsapp.net", "u1@s.whatsapp.net", formReply),
    ).toBe(true);
    expect(handled[0]?.endsWith("tix film @surabaya --now")).toBe(true);
  });
});
