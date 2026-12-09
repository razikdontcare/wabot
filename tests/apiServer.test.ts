import { describe, expect, test } from "bun:test";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import {
  broadcastQRUpdate,
  createApiApp,
  getActiveStreamCounts,
} from "../src/api.js";
import {
  registerPublicDownload,
  removePublicDownload,
} from "../src/shared/utils/publicDownloadStore.js";

const BASIC_AUTH = `Basic ${Buffer.from("testadmin:testsecret").toString("base64")}`;

describe("API Server (createApiApp, streaming downloads, SSE cleanup)", () => {
  test("createApiApp serves routes without starting a listening server", async () => {
    const app = createApiApp({ username: "testadmin", password: "testsecret" });

    const unauth = await app.request("/api/status");
    expect(unauth.status).toBe(401);

    const auth = await app.request("/api/status", {
      headers: { Authorization: BASIC_AUTH },
    });
    expect(auth.status).toBe(200);
    const json = (await auth.json()) as { status: string; connected: boolean };
    expect(typeof json.status).toBe("string");
  });

  test("/downloads/:token streams files, supports byte Range requests, sanitizes filename, and returns 404 when deleted", async () => {
    const app = createApiApp({ username: "testadmin", password: "testsecret" });
    const filePath = join(tmpdir(), `api-dl-test-${randomUUID()}.bin`);
    const payload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    await fs.writeFile(filePath, payload);

    const entry = registerPublicDownload({
      filePath,
      filename: 'clip "quoted"\r\n.mp4',
      size: payload.length,
      mimeType: "video/mp4",
    });

    try {
      // Invalid token format
      const badToken = await app.request("/downloads/not-a-valid-hex-token");
      expect(badToken.status).toBe(400);

      // Full 200 stream
      const fullResp = await app.request(`/downloads/${entry.token}`);
      expect(fullResp.status).toBe(200);
      expect(fullResp.headers.get("accept-ranges")).toBe("bytes");
      expect(fullResp.headers.get("content-length")).toBe(String(payload.length));
      const disposition = fullResp.headers.get("content-disposition") || "";
      expect(disposition).not.toContain("\r");
      expect(disposition).not.toContain("\n");
      const fullBytes = Buffer.from(await fullResp.arrayBuffer());
      expect(fullBytes.equals(payload)).toBe(true);

      // Partial 206 byte-range stream
      const rangeResp = await app.request(`/downloads/${entry.token}`, {
        headers: { Range: "bytes=10-19" },
      });
      expect(rangeResp.status).toBe(206);
      expect(rangeResp.headers.get("content-range")).toBe(
        `bytes 10-19/${payload.length}`,
      );
      expect(rangeResp.headers.get("content-length")).toBe("10");
      expect(await rangeResp.text()).toBe("ABCDEFGHIJ");

      // Out-of-bounds range -> 416
      const badRange = await app.request(`/downloads/${entry.token}`, {
        headers: { Range: "bytes=999-1200" },
      });
      expect(badRange.status).toBe(416);

      // Deleted backing file -> clean 404 without leaking path internals
      await fs.unlink(filePath);
      const missingResp = await app.request(`/downloads/${entry.token}`);
      expect(missingResp.status).toBe(404);
      const missingJson = (await missingResp.json()) as Record<string, unknown>;
      expect(missingJson.details).toBeUndefined();
    } finally {
      await removePublicDownload(entry.token);
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test("/api/qr/stream sets X-Accel-Buffering: no, broadcasts updates, and cleans up on cancel without leaking", async () => {
    const app = createApiApp({ username: "testadmin", password: "testsecret" });
    const before = getActiveStreamCounts().qr;

    const resp = await app.request("/api/qr/stream", {
      headers: { Authorization: BASIC_AUTH },
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toBe("text/event-stream");
    expect(resp.headers.get("x-accel-buffering")).toBe("no");
    expect(resp.headers.get("access-control-allow-origin")).toBeNull();
    expect(getActiveStreamCounts().qr).toBe(before + 1);

    const reader = resp.body!.getReader();
    const decoder = new TextDecoder();

    // Initial connected chunk
    const first = await reader.read();
    expect(decoder.decode(first.value)).toContain('"type":"connected"');

    // Broadcast a new_qr event and verify delivery
    broadcastQRUpdate("new_qr", { qr: "demo-qr-string" });
    const next = await reader.read();
    expect(decoder.decode(next.value)).toContain('"type":"new_qr"');

    // Cancel stream -> must clean up connection and clear keep-alive timer
    await reader.cancel();
    expect(getActiveStreamCounts().qr).toBe(before);
  });

  test("/api/logs/stream sets X-Accel-Buffering: no and cleans up on cancel", async () => {
    const app = createApiApp({ username: "testadmin", password: "testsecret" });
    const before = getActiveStreamCounts().logs;

    const resp = await app.request("/api/logs/stream", {
      headers: { Authorization: BASIC_AUTH },
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get("x-accel-buffering")).toBe("no");
    expect(getActiveStreamCounts().logs).toBe(before + 1);

    const reader = resp.body!.getReader();
    await reader.read(); // history event
    await reader.cancel();
    expect(getActiveStreamCounts().logs).toBe(before);
  });
});
