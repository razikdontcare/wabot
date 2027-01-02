import { beforeEach, describe, expect, it } from "bun:test";
import {
  compassDirectionId,
  findNearestTixCity,
  haversineKm,
  parseBmkgCoordinates,
  parseCoordinateString,
  sortTheatersByDistance,
} from "../src/shared/utils/geoHelper.js";
import { formatGempaDistanceBlock } from "../src/domain/services/GempaService.js";
import {
  clearLocationRepliesForTests,
  extractLocationFromMessage,
  handlePendingLocationReply,
  registerLocationCallback,
  requestUserLocation,
} from "../src/app/handlers/locationReplies.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";

describe("Feature E: requestLocation & geo calculations", () => {
  beforeEach(() => {
    clearLocationRepliesForTests();
  });

  it("computes accurate Haversine distances and Indonesian compass directions", () => {
    // Jakarta to Bandung is ~120 km SE (Tenggara)
    const km = haversineKm(-6.2088, 106.8456, -6.9175, 107.6191);
    expect(km).toBeGreaterThan(105);
    expect(km).toBeLessThan(135);
    expect(compassDirectionId(-6.2088, 106.8456, -6.9175, 107.6191)).toBe("Tenggara");
    expect(Number.isNaN(haversineKm(999, 0, 0, 0))).toBe(true);
  });

  it("parses BMKG Coordinates and Lintang/Bujur strings accurately", () => {
    expect(parseBmkgCoordinates({ Coordinates: "-7.25,112.75" })).toEqual({
      lat: -7.25,
      lon: 112.75,
    });
    expect(parseBmkgCoordinates({ Lintang: "6.20 LS", Bujur: "106.84 BT" })).toEqual({
      lat: -6.2,
      lon: 106.84,
    });
    expect(parseBmkgCoordinates({ Lintang: "3.59 LU", Bujur: "98.67 BB" })).toEqual({
      lat: 3.59,
      lon: -98.67,
    });
    expect(parseCoordinateString("-6.2088, 106.8456")).toEqual({
      lat: -6.2088,
      lon: 106.8456,
    });
    expect(parseCoordinateString("invalid")).toBeNull();
  });

  it("formats BMKG earthquake distance block", () => {
    const block = formatGempaDistanceBlock(
      {
        Tanggal: "02 Jan 2027",
        Jam: "10:00:00 WIB",
        DateTime: "2027-01-02T03:00:00+00:00",
        Coordinates: "-6.9175,107.6191",
        Lintang: "6.92 LS",
        Bujur: "107.62 BT",
        Magnitude: "4.8",
        Kedalaman: "10 km",
        Wilayah: "Kota Bandung",
      },
      -6.2088,
      106.8456,
    );
    expect(block).toContain("km ke arah *Tenggara*");
    expect(block).toContain("Dekat");
  });

  it("finds nearest TIX city and sorts theaters ascending while dropping zero coords", () => {
    const cities = [
      { id: "1", name: "JAKARTA" },
      { id: "2", name: "BANDUNG" },
      { id: "3", name: "SURABAYA" },
    ];
    const nearest = findNearestTixCity(-6.9, 107.6, cities);
    expect(nearest?.city.name).toBe("BANDUNG");

    const sorted = sortTheatersByDistance(-6.9, 107.6, [
      { id: "t1", name: "Far", address: "", city: "BDG", latitude: -6.95, longitude: 107.7 },
      { id: "t2", name: "Zero", address: "", city: "BDG", latitude: 0, longitude: 0 },
      { id: "t3", name: "Near", address: "", city: "BDG", latitude: -6.905, longitude: 107.605 },
    ]);
    expect(sorted.map((t) => t.id)).toEqual(["t3", "t1"]);
  });

  it("handles requestUserLocation + single-use PN/LID location reply callback", async () => {
    const sent: unknown[] = [];
    const sock = {
      sendMessage: async (_jid: string, content: unknown) => {
        sent.push(content);
        return { key: { id: "loc-req" } };
      },
    } as unknown as WebSocketInfo;

    let received: { lat: number; lon: number } | null = null;
    registerLocationCallback("gempa", async (_s, _j, _u, location) => {
      received = { lat: location.lat, lon: location.lon };
    });

    await requestUserLocation(
      sock,
      "g@g.us",
      "628111@s.whatsapp.net",
      { key: { participantAlt: "9111@lid" } },
      "gempa",
      "Kirim lokasi kamu",
    );
    expect(sent[0]).toEqual({ requestLocation: true });
    expect(sent[1]).toEqual({ text: "Kirim lokasi kamu" });

    const pinMsg = {
      key: { remoteJid: "g@g.us", id: "pin-1" },
      message: {
        locationMessage: { degreesLatitude: -6.2, degreesLongitude: 106.8 },
      },
    };
    expect(extractLocationFromMessage(pinMsg)).toEqual({ lat: -6.2, lon: 106.8 });

    // Wrong user cannot consume
    expect(await handlePendingLocationReply(sock, "g@g.us", "other@s.whatsapp.net", pinMsg)).toBe(false);
    // Linked LID owner consumes once
    expect(await handlePendingLocationReply(sock, "g@g.us", "9111@lid", pinMsg)).toBe(true);
    expect(received).toEqual({ lat: -6.2, lon: 106.8 });
    // Second reply does not re-trigger
    expect(await handlePendingLocationReply(sock, "g@g.us", "628111@s.whatsapp.net", pinMsg)).toBe(false);
  });
});
