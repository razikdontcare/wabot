import { beforeEach, describe, expect, it } from "bun:test";
import {
  generateWAMessageContent,
  type AnyMessageContent,
} from "baileys";
import { patchInteractiveMessageForDevice } from "../node_modules/baileys/lib/Utils/interactive-messages.js";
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
  inferFormKindFromAnswers,
  registerMcpConfirmation,
  registerPendingForm,
} from "../src/app/handlers/interactiveRouter.js";
import {
  clearLocationRepliesForTests,
  handlePendingLocationReply,
  registerLocationCallback,
  requestUserLocation,
} from "../src/app/handlers/locationReplies.js";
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
    clearLocationRepliesForTests();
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

  it("handles cross-chat Group -> DM form submissions, Android wrappers, and multi-member group forms", async () => {
    const handled: Array<{ text: string; jid: string; bypassCooldown?: boolean }> = [];
    const fakeHandler = {
      handleCommand: async (
        text: string,
        jid: string,
        _user: string,
        _sock: WebSocketInfo,
        _msg: unknown,
        options?: { bypassCooldown?: boolean },
      ) => {
        handled.push({ text, jid, bypassCooldown: options?.bypassCooldown });
      },
    } as unknown as CommandHandler;
    const { sock, sent } = createFakeSock(false);

    registerPendingForm({
      kind: "dl_request",
      jid: "group1@g.us",
      userIds: ["owner@s.whatsapp.net"],
      messageId: "form-msg-1",
      allowAnyGroupMember: true,
    });

    // Exact Android behavior: form sent in group, reply delivered to bot DM with stanzaId & remoteJid
    const androidDmReply = {
      key: { remoteJid: "owner@s.whatsapp.net", id: "dm-reply-1" },
      message: {
        interactiveResponseMessage: {
          body: {
            text: "URL (http/https)\nhttps://vt.tiktok.com/YSJWj6EqLe/\n\nPilih format\n🎬 Video (MP4)\n\nOpsi TikTok (opsional)\nNormal",
          },
          contextInfo: {
            stanzaId: "form-msg-1",
            remoteJid: "group1@g.us",
          },
          nativeFlowResponseMessage: {
            name: "form_message",
            paramsJson: JSON.stringify({
              response: JSON.stringify({
                url: "https://vt.tiktok.com/YSJWj6EqLe/",
                mode: "🎬 Video (MP4)",
                extra: "Normal",
              }),
            }),
          },
        },
      },
    };

    const tap = normalizeInteractiveTap(androidDmReply);
    expect(tap?.kind).toBe("form");
    expect(tap?.quotedRemoteJid).toBe("group1@g.us");

    expect(
      await handleInteractiveResponse(
        fakeHandler,
        sock,
        "owner@s.whatsapp.net",
        "owner@s.whatsapp.net",
        androidDmReply,
      ),
    ).toBe(true);
    expect(handled[0]).toEqual({
      text: expect.stringContaining("dl https://vt.tiktok.com/YSJWj6EqLe/"),
      jid: "group1@g.us",
      bypassCooldown: true,
    });
    expect((sent[0] as { text: string }).text).toContain("memproses dan mengirim hasil di grup");

    // Another group member can still submit the same group form (msg:<id> kept for TTL)
    const memberReply = {
      key: { remoteJid: "member2@s.whatsapp.net", id: "dm-reply-2" },
      message: {
        interactiveResponseMessage: {
          contextInfo: {
            stanzaId: "form-msg-1",
            remoteJid: "group1@g.us",
          },
          nativeFlowResponseMessage: {
            name: "form_message",
            paramsJson: JSON.stringify({
              flow_token: "tok-123",
              version: 2,
              url: "https://vt.tiktok.com/second/",
              mode: "🎵 Audio (OGG/Opus)",
              extra: "Mode curl-ua",
            }),
          },
        },
      },
    };
    expect(
      await handleInteractiveResponse(
        fakeHandler,
        sock,
        "member2@s.whatsapp.net",
        "member2@s.whatsapp.net",
        memberReply,
      ),
    ).toBe(true);
    expect(handled[1]?.text.endsWith("dl audio --curl-ua https://vt.tiktok.com/second/")).toBe(true);
    expect(handled[1]?.jid).toBe("group1@g.us");
    expect((sent[1] as { text: string }).text).toContain("memproses dan mengirim hasil di grup");

    // Stateless fallback via body.text Q&A when paramsJson is malformed and no pending entry exists
    clearInteractiveRouterStateForTests();
    const bodyOnlyReply = {
      key: { remoteJid: "user3@s.whatsapp.net", id: "dm-reply-3" },
      message: {
        interactiveResponseMessage: {
          body: {
            text: "URL (http/https)\nhttps://vt.tiktok.com/bodyonly/\n\nPilih format\n📄 Audio sebagai Dokumen (MP3)\n\nOpsi TikTok (opsional)\nNormal",
          },
          nativeFlowResponseMessage: {
            name: "form_message",
            paramsJson: "{not-json",
          },
        },
      },
    };
    expect(inferFormKindFromAnswers(normalizeInteractiveTap(bodyOnlyReply)!.kind === "form" ? (normalizeInteractiveTap(bodyOnlyReply) as { answers: Record<string, string> }).answers : {})).toBe("dl_request");
    expect(
      await handleInteractiveResponse(
        fakeHandler,
        sock,
        "user3@s.whatsapp.net",
        "user3@s.whatsapp.net",
        bodyOnlyReply,
      ),
    ).toBe(true);
    expect(handled[2]?.text.endsWith("dl audio --doc https://vt.tiktok.com/bodyonly/")).toBe(true);

    // RPG party mode submitted in DM routes back to origin group and sends DM ack
    registerPendingForm({
      kind: "rpg_setup",
      jid: "rpg-group@g.us",
      userIds: ["hero@s.whatsapp.net"],
      messageId: "rpg-form-1",
      allowAnyGroupMember: true,
    });
    const rpgPartyReply = {
      key: { remoteJid: "hero@s.whatsapp.net", id: "dm-reply-4" },
      message: {
        interactiveResponseMessage: {
          contextInfo: {
            stanzaId: "rpg-form-1",
            remoteJid: "rpg-group@g.us",
          },
          nativeFlowResponseMessage: {
            name: "form_message",
            paramsJson: JSON.stringify({
              mode: "Party",
              archetype: "Pendekar (Tangguh)",
              hero_name: "Bima",
            }),
          },
        },
      },
    };
    expect(
      await handleInteractiveResponse(
        fakeHandler,
        sock,
        "hero@s.whatsapp.net",
        "hero@s.whatsapp.net",
        rpgPartyReply,
      ),
    ).toBe(true);
    expect(handled[3]?.jid).toBe("rpg-group@g.us");
    expect(handled[3]?.text.endsWith("rpg mulai party pendekar")).toBe(true);
    expect((sent[2] as { text: string }).text).toContain("memproses dan mengirim hasil di grup");
  });

  it("normalizes option titles across all 6 interactive forms", () => {
    expect(
      buildCommandFromFormAnswers("dl_request", {
        url: "cek link ini https://vt.tiktok.com/abc/ keren",
        mode: "📄 Video sebagai Dokumen",
        extra: "Mode curl-ua",
      }),
    ).toBe("dl --doc --curl-ua https://vt.tiktok.com/abc/");
    expect(
      buildCommandFromFormAnswers("cekresi_track", {
        courier: "Shopee Express (SPX)",
        resi: "SPXID 999",
      }),
    ).toBe("cekresi spx SPXID999");
    expect(
      buildCommandFromFormAnswers("kurs_convert", {
        from: "USD (Dolar AS)",
        to: "IDR (Rupiah)",
        amount: "25",
      }),
    ).toBe("kurs 25 USD IDR");
    expect(
      buildCommandFromFormAnswers("rpg_setup", {
        mode: "Solo",
        archetype: "Penjelajah (Lincah)",
        hero_name: "Raka",
      }),
    ).toBe("rpg mulai solo penjelajah Raka");
    expect(
      buildCommandFromFormAnswers("remind_create", {
        time_preset: "Besok pagi (08:00)",
        delivery: "Native WA",
        message: "Standup",
      }),
    ).toBe("remind --native besok pagi | Standup");
    expect(
      buildCommandFromFormAnswers("tix_search", {
        city: "Jakarta",
        view: "Sedang Tayang",
        date: "Hari Ini",
      }),
    ).toBe("tix film @jakarta --now");
  });

  it("sendOfferCard omits cta_copy alongside limitedTimeOffer so Android device=0 stays unwrapped while device=1 gets cta_copy", async () => {
    const { sock, sent } = createFakeSock(false);
    await sendOfferCard(sock, "123@s.whatsapp.net", {
      offerTitle: "Diskon 90%",
      body: "Promo terbatas",
      copyCode: "https://example.com/deal",
      url: "https://example.com/deal",
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const payload = sent[0] as {
      interactive: {
        nativeFlow: {
          buttons: Array<{ type: string }>;
          limitedTimeOffer: { copyCode?: string; url?: string };
        };
      };
    };
    expect(payload.interactive.nativeFlow.buttons.map((b) => b.type)).toEqual(["cta_url"]);
    expect(payload.interactive.nativeFlow.limitedTimeOffer.copyCode).toBe("https://example.com/deal");

    const built = await generateWAMessageContent(sent[0], { upload: async () => ({}) } as never);
    const forPhone = patchInteractiveMessageForDevice(built, "123@s.whatsapp.net");
    const forWeb = patchInteractiveMessageForDevice(built, "123:1@s.whatsapp.net");

    expect(forPhone?.documentWithCaptionMessage).toBeFalsy();
    expect(forPhone?.interactiveMessage?.nativeFlowMessage?.messageParamsJson).toContain("limited_time_offer");
    const webButtons = forWeb?.interactiveMessage?.nativeFlowMessage?.buttons ?? [];
    expect(webButtons.some((b) => b.name === "cta_copy")).toBe(true);

    // Copy-only offer card should also work cleanly with buttons: []
    await sendOfferCard(sock, "123@s.whatsapp.net", {
      offerTitle: "Copy Only",
      body: "Salin kode",
      copyCode: "PROMO2027",
    });
    const copyOnlyBuilt = await generateWAMessageContent(sent[1], { upload: async () => ({}) } as never);
    const copyOnlyPhone = patchInteractiveMessageForDevice(copyOnlyBuilt, "123@s.whatsapp.net");
    const copyOnlyWeb = patchInteractiveMessageForDevice(copyOnlyBuilt, "123:1@s.whatsapp.net");
    expect(copyOnlyPhone?.documentWithCaptionMessage).toBeFalsy();
    expect(copyOnlyWeb?.interactiveMessage?.nativeFlowMessage?.buttons?.some((b) => b.name === "cta_copy")).toBe(true);
  });

  it("allows replying with GPS location in DM after requesting location in a group", async () => {
    const received: Array<{ jid: string; lat: number; lon: number; origin: string }> = [];
    registerLocationCallback("gempa", async (_sock, jid, _user, loc, pending) => {
      received.push({ jid, lat: loc.lat, lon: loc.lon, origin: pending.jid });
    });

    const { sock } = createFakeSock(false);
    await requestUserLocation(
      sock,
      "group-loc@g.us",
      "user-loc@s.whatsapp.net",
      { key: { remoteJid: "group-loc@g.us" } },
      "gempa",
      "Share lokasi",
    );

    const locReply = {
      key: { remoteJid: "user-loc@s.whatsapp.net", id: "loc-1" },
      message: {
        locationMessage: {
          degreesLatitude: -6.2,
          degreesLongitude: 106.8,
        },
      },
    };
    expect(
      await handlePendingLocationReply(sock, "user-loc@s.whatsapp.net", "user-loc@s.whatsapp.net", locReply),
    ).toBe(true);
    expect(received).toEqual([
      { jid: "user-loc@s.whatsapp.net", lat: -6.2, lon: 106.8, origin: "group-loc@g.us" },
    ]);
    // Single-use consumed
    expect(
      await handlePendingLocationReply(sock, "group-loc@g.us", "user-loc@s.whatsapp.net", locReply),
    ).toBe(false);
  });
});
