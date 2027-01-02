import { describe, expect, test } from "bun:test";
import { DisconnectReason } from "baileys";
import type { AnyBulkWriteOperation } from "mongodb";
import {
  createMongoKeyStore,
  type AuthDocument,
  type MongoKeysCollection,
} from "../src/infrastructure/config/auth.js";
import {
  classifyDisconnectAction,
  DEFAULT_RECENT_MESSAGE_CACHE,
  ensureMessagesIndexes,
} from "../src/app/client/BotClient.js";

function createFakeKeysCollection(opts?: { failBulkWrite?: boolean }) {
  const docs = new Map<string, AuthDocument>();
  let bulkWriteCalls = 0;
  let deleteOneCalls = 0;
  let updateOneCalls = 0;
  let cursorClosed = 0;

  const matchesFilter = (
    doc: AuthDocument,
    filter: Record<string, unknown>,
  ): boolean => {
    const idCond = filter._id;
    if (typeof idCond === "string" && doc._id !== idCond) return false;
    if (idCond && typeof idCond === "object") {
      const cond = idCond as { $in?: string[]; $gte?: string; $lt?: string };
      if (cond.$in && !cond.$in.includes(doc._id)) return false;
      if (cond.$gte !== undefined && doc._id < cond.$gte) return false;
      if (cond.$lt !== undefined && doc._id >= cond.$lt) return false;
    }
    const dataCond = filter.data as { $ne?: unknown } | undefined;
    if (dataCond && "$ne" in dataCond && dataCond.$ne === null) {
      if (doc.data === null || doc.data === undefined) return false;
    }
    return true;
  };

  const applyUpdateOne = (
    filter: { _id?: string },
    update: { $set?: Partial<AuthDocument> },
  ) => {
    updateOneCalls++;
    const id = String(filter._id);
    const existing = docs.get(id) ?? { _id: id };
    docs.set(id, { ...existing, ...(update.$set ?? {}) });
  };

  const applyDeleteOne = (filter: { _id?: string }) => {
    deleteOneCalls++;
    docs.delete(String(filter._id));
  };

  const collection = {
    find(filter: Record<string, unknown>) {
      const matched = Array.from(docs.values())
        .filter((d) => matchesFilter(d, filter))
        .sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));

      return {
        async toArray() {
          return matched;
        },
        async *[Symbol.asyncIterator]() {
          for (const doc of matched) {
            yield doc;
          }
        },
        async close() {
          cursorClosed++;
        },
      };
    },
    async bulkWrite(ops: AnyBulkWriteOperation<AuthDocument>[]) {
      bulkWriteCalls++;
      if (opts?.failBulkWrite) {
        throw new Error("Simulated bulkWrite failure");
      }
      for (const op of ops) {
        if ("updateOne" in op) {
          applyUpdateOne(
            op.updateOne.filter as { _id?: string },
            op.updateOne.update as { $set?: Partial<AuthDocument> },
          );
        } else if ("deleteOne" in op) {
          applyDeleteOne(op.deleteOne.filter as { _id?: string });
        }
      }
      return {};
    },
    async updateOne(
      filter: { _id?: string },
      update: { $set?: Partial<AuthDocument> },
    ) {
      applyUpdateOne(filter, update);
      return {};
    },
    async deleteOne(filter: { _id?: string }) {
      applyDeleteOne(filter);
      return {};
    },
    async deleteMany() {
      docs.clear();
      return {};
    },
  } as unknown as MongoKeysCollection;

  return {
    collection,
    docs,
    stats: () => ({
      bulkWriteCalls,
      deleteOneCalls,
      updateOneCalls,
      cursorClosed,
    }),
  };
}

async function collectAsync<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
  }
  return out;
}

describe("Baileys v7.2.0 MongoDB Auth Key Store (C1)", () => {
  test("roundtrips message-secret records and deletes entries with deleteOne when set to null", async () => {
    const fake = createFakeKeysCollection();
    const store = createMongoKeyStore(async () => fake.collection);

    const secretBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    await store.set({
      "message-secret": {
        "chat1:user1:msg1": {
          secret: secretBytes,
          timestampS: 1700000000,
          expiresAtS: 1700086400,
        },
        "chat1:user1:msg2": {
          secret: new Uint8Array([9, 10, 11]),
        },
      },
    });

    const fetched = await store.get("message-secret", [
      "chat1:user1:msg1",
      "chat1:user1:msg2",
    ]);
    expect(fetched["chat1:user1:msg1"]).toBeDefined();
    expect(Array.from(fetched["chat1:user1:msg1"].secret)).toEqual(
      Array.from(secretBytes),
    );
    expect(fetched["chat1:user1:msg1"].timestampS).toBe(1700000000);
    expect(fetched["chat1:user1:msg1"].expiresAtS).toBe(1700086400);

    // Delete msg1 by setting null -> must remove document completely, not store tombstone
    await store.set({
      "message-secret": {
        "chat1:user1:msg1": null,
      },
    });

    expect(fake.docs.has("message-secret-chat1:user1:msg1")).toBe(false);
    expect(fake.docs.has("message-secret-chat1:user1:msg2")).toBe(true);
    expect(fake.stats().deleteOneCalls).toBe(1);

    const remainingIds = await collectAsync(store.listIds!("message-secret"));
    expect(remainingIds).toEqual(["chat1:user1:msg2"]);
    expect(fake.stats().cursorClosed).toBe(1);
  });

  test("listIds and list exclude legacy null tombstones and prevent sender-key prefix collisions", async () => {
    const fake = createFakeKeysCollection();
    // Simulate a legacy tombstone left behind by pre-v7.2.0 upsert behavior
    fake.docs.set("message-secret-legacy-deleted", {
      _id: "message-secret-legacy-deleted",
      data: null,
    });

    const store = createMongoKeyStore(async () => fake.collection);

    await store.set({
      "message-secret": {
        "live-secret": { secret: new Uint8Array([42]) },
      },
      "sender-key": {
        "123@g.us::555.0": new Uint8Array([7, 8]),
      },
      "sender-key-memory": {
        "123@g.us": { "555@s.whatsapp.net": true },
      },
    });

    expect(await collectAsync(store.listIds!("message-secret"))).toEqual([
      "live-secret",
    ]);
    expect(await collectAsync(store.listIds!("sender-key"))).toEqual([
      "123@g.us::555.0",
    ]);
    expect(await collectAsync(store.listIds!("sender-key-memory"))).toEqual([
      "123@g.us",
    ]);

    const senderKeyEntries = await collectAsync(store.list!("sender-key"));
    expect(senderKeyEntries.length).toBe(1);
    expect(senderKeyEntries[0][0]).toBe("123@g.us::555.0");
    expect(Array.from(senderKeyEntries[0][1])).toEqual([7, 8]);
  });

  test("falls back cleanly to individual updateOne and deleteOne when bulkWrite fails", async () => {
    const fake = createFakeKeysCollection({ failBulkWrite: true });
    const store = createMongoKeyStore(async () => fake.collection);

    fake.docs.set("lid-mapping-stale", {
      _id: "lid-mapping-stale",
      data: undefined,
    });

    await store.set({
      "lid-mapping": {
        fresh: "12345@lid",
        stale: null,
      },
    });

    expect(fake.docs.has("lid-mapping-fresh")).toBe(true);
    expect(fake.docs.has("lid-mapping-stale")).toBe(false);
    expect(fake.stats().updateOneCalls).toBe(1);
    expect(fake.stats().deleteOneCalls).toBe(1);

    await store.clear!();
    expect(fake.docs.size).toBe(0);
  });
});

describe("Baileys v7.2.0 BotClient Adjustments (C2–C4)", () => {
  test("ensureMessagesIndexes drops legacy unique index and creates (remoteJid, id, fromMe) unique index", async () => {
    const dropped: string[] = [];
    const created: Array<{
      spec: Record<string, 1 | -1>;
      options?: Record<string, unknown>;
    }> = [];

    await ensureMessagesIndexes({
      async dropIndex(name) {
        dropped.push(name);
      },
      async createIndex(spec, options) {
        created.push({ spec, options });
      },
    });

    expect(dropped).toEqual(["remoteJid_1_id_1"]);
    expect(created).toContainEqual({
      spec: { remoteJid: 1, id: 1, fromMe: 1 },
      options: { unique: true },
    });
    expect(created).toContainEqual({
      spec: { createdAt: 1 },
      options: { expireAfterSeconds: 7 * 24 * 60 * 60 },
    });
    expect(created).toContainEqual({
      spec: { remoteJid: 1, createdAt: -1 },
      options: undefined,
    });
  });

  test("ensureMessagesIndexes ignores IndexNotFound (27) on fresh collections", async () => {
    let createdCount = 0;

    await ensureMessagesIndexes({
      async dropIndex() {
        const err = new Error("index not found") as Error & {
          code?: number;
          codeName?: string;
        };
        err.code = 27;
        err.codeName = "IndexNotFound";
        throw err;
      },
      async createIndex() {
        createdCount++;
      },
    });

    expect(createdCount).toBe(3);
  });

  test("classifyDisconnectAction matches Baileys v7.2.0 DisconnectReason semantics", () => {
    expect(classifyDisconnectAction(DisconnectReason.loggedOut)).toBe("logout");
    expect(classifyDisconnectAction(DisconnectReason.connectionReplaced)).toBe(
      "stop",
    );
    expect(classifyDisconnectAction(DisconnectReason.badSession)).toBe(
      "reconnect",
    );
    expect(classifyDisconnectAction(DisconnectReason.connectionLost)).toBe(
      "reconnect",
    );
    expect(classifyDisconnectAction(DisconnectReason.restartRequired)).toBe(
      "reconnect",
    );
    expect(classifyDisconnectAction(DisconnectReason.connectionClosed)).toBe(
      "reconnect",
    );
    expect(classifyDisconnectAction(undefined)).toBe("reconnect");
  });

  test("DEFAULT_RECENT_MESSAGE_CACHE sets explicit capacity with no TTL limit", () => {
    expect(DEFAULT_RECENT_MESSAGE_CACHE.maxMessages).toBe(512);
    expect(DEFAULT_RECENT_MESSAGE_CACHE.ttlMs).toBeUndefined();
  });

  test("baileys@7.4.0 and ws >= 8.23.4 are installed per security requirements", async () => {
    const baileysPkg = await Bun.file("node_modules/baileys/package.json").json();
    const wsPkg = await Bun.file("node_modules/ws/package.json").json();

    expect(baileysPkg.version).toBe("7.4.0");
    const [maj, min, patch] = String(wsPkg.version).split(".").map(Number);
    const meetsWsMin =
      maj > 8 || (maj === 8 && (min > 23 || (min === 23 && patch >= 4)));
    expect(meetsWsMin).toBe(true);
  });
});
