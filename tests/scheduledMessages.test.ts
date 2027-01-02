import { describe, expect, it } from "bun:test";
import {
  cancelNativeMessage,
  parseScheduleTimestamp,
  scheduleNativeMessage,
  validateScheduledTime,
} from "../src/domain/services/ScheduledMessageService.js";
import { ReminderService } from "../src/domain/services/ReminderService.js";
import type { WebSocketInfo } from "../src/shared/types/types.js";

describe("Feature F: Native Scheduled Messages", () => {
  it("validates scheduled timestamps (min 60s lead, max 30 days)", () => {
    const now = Date.now();
    expect(validateScheduledTime(new Date(now + 10_000), now).ok).toBe(false);
    expect(validateScheduledTime(new Date(now + 120_000), now).ok).toBe(true);
    expect(
      validateScheduledTime(new Date(now + 31 * 24 * 60 * 60 * 1000), now).ok,
    ).toBe(false);
    expect(validateScheduledTime(new Date("invalid"), now).ok).toBe(false);
  });

  it("parses WIB ISO-like timestamps accurately", () => {
    const dt = parseScheduleTimestamp("2027-01-10 09:30");
    expect(dt?.toISOString()).toBe("2027-01-10T02:30:00.000Z");
    expect(parseScheduleTimestamp("not a date")).toBeNull();
  });

  it("schedules with scheduledTimestamp and handles unschedule failure gracefully", async () => {
    let capturedOpts: unknown;
    let unscheduleThrows = false;
    const sock = {
      sendMessage: async (_jid: string, _content: unknown, opts?: unknown) => {
        capturedOpts = opts;
        return { key: { remoteJid: "g@g.us", id: "sched-1", fromMe: true } };
      },
      unscheduleMessage: async () => {
        if (unscheduleThrows) throw new Error("not in cache");
      },
    } as unknown as WebSocketInfo;

    const when = new Date(Date.now() + 5 * 60_000);
    const res = await scheduleNativeMessage(sock, "g@g.us", { text: "Halo" }, when);
    expect(res.key.id).toBe("sched-1");
    expect((capturedOpts as { scheduledTimestamp: Date }).scheduledTimestamp).toBe(when);

    expect((await cancelNativeMessage(sock, "g@g.us", res.key)).cancelled).toBe(true);
    unscheduleThrows = true;
    const failed = await cancelNativeMessage(sock, "g@g.us", res.key);
    expect(failed.cancelled).toBe(false);
    expect(failed.reason).toContain("restart");
  });

  it("ReminderService.getUpcoming excludes native reminders to prevent double-delivery", async () => {
    let capturedFilter: Record<string, unknown> | undefined;
    const fakeService = Object.create(ReminderService.prototype) as ReminderService;
    Object.defineProperty(fakeService, "collection", {
      get: () => ({
        find: (filter: Record<string, unknown>) => {
          capturedFilter = filter;
          return { toArray: async () => [] };
        },
      }),
    });

    await fakeService.getUpcoming(1);
    expect(capturedFilter?.delivered).toBe(false);
    expect(capturedFilter?.deliveryMode).toEqual({ $ne: "native" });
  });
});
