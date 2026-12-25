/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { HubNotice } from "../../main/services/hubStorage";
import type { MetaRecords } from "../storage/database";
import type { NotificationData } from "./push";

type Shown = { title: string; body: string; data: NotificationData };

const meta = new Map<string, unknown>();
const answered = (result?: unknown) => {
  const request: { result?: unknown; onsuccess?: () => void } = { result };
  queueMicrotask(() => request.onsuccess?.());
  return request;
};
const transaction = () => {
  const one: { objectStore: unknown; oncomplete?: () => void } = { objectStore: () => ({ get: (key: string) => answered(meta.get(key)), put: (record: { key: string }) => meta.set(record.key, record) }) };
  setImmediate(() => one.oncomplete?.());
  return one;
};
const database = { version: Infinity, objectStoreNames: { contains: () => true }, transaction, close: () => undefined };

/** What a push puts on the lock screen and on the icon, with these chats known to the phone and these notices on her server. */
const ring = async (titles: Record<string, string>, notices: Array<Partial<HubNotice>>): Promise<{ shown: Shown[]; icon?: number }> => {
  const { privateKey } = await crypto.subtle.generateKey("Ed25519", false, ["sign"]) as CryptoKeyPair;
  meta.clear();
  meta.set("hub-pairing", { hubUrl: "https://hub.test", hubId: "hub", deviceId: "phone" } satisfies MetaRecords["hub-pairing"]);
  meta.set("hub-identity", { deviceId: "phone", privateKey });
  meta.set("chatTitles", { titles } satisfies MetaRecords["chatTitles"]);
  const shown: Shown[] = [];
  let icon: number | undefined;
  Object.assign(globalThis, {
    indexedDB: { open: () => answered(database) },
    fetch: async () => Response.json({ head: notices.length, seen: 0, notices: notices.map((notice, index) => ({ seq: index + 1, conversationId: "", kind: "reply", title: "", body: "", createdAt: "2026-12-25T10:00:00.000Z", ...notice })) }),
    self: {
      registration: { showNotification: async (title: string, { body, data }: Shown) => void shown.push({ title, body, data }), getNotifications: async () => [] },
      clients: { matchAll: async () => [] },
      navigator: { setAppBadge: async (count: number) => { icon = count; } }
    }
  });
  const { onPush } = await import("./push");
  await onPush();
  return { shown, icon };
};
const about = (body: string, data: NotificationData, title = "AccordAgents"): Shown => ({ title, body, data });

const CASES: Array<{ name: string; notices: Array<Partial<HubNotice>>; shown: Shown[]; icon?: number }> = [
  { name: "the newest reply, in its thread, under the name the phone knows the chat by",
    notices: [{ conversationId: "b", messageId: "older" }, { conversationId: "b", title: "Bugs", body: "It is fixed.", messageId: "newer", threadRootId: "root" }],
    shown: [about("New message in Beta", { action: "open", conversationId: "b", messageId: "newer", threadRootId: "root" })], icon: 1 },
  { name: "a permission that waits at the end of its chat, whatever is said after it",
    notices: [{ conversationId: "b", kind: "approval", body: "rm -rf" }, { conversationId: "b", messageId: "later" }],
    shown: [about("Approval needed in Beta", { action: "open", conversationId: "b", asks: true })], icon: 1 },
  { name: "several chats, each in its own line, and on the icon every one that moved",
    notices: [{ conversationId: "b", messageId: "b1" }, { conversationId: "c", title: "Gamma", messageId: "c1" }, { conversationId: "c", title: "Gamma", kind: "approval" }, { conversationId: "nameless" }],
    shown: [about("New message in Beta", { action: "open", conversationId: "b", messageId: "b1" }), about("Approval needed in Gamma", { action: "open", conversationId: "c", asks: true })], icon: 3 },
  { name: "a chat the phone has not heard of, by the server's name for it, and nothing about one that has none",
    notices: [{ conversationId: "new", title: "Gamma" }, { conversationId: "nameless" }],
    shown: [about("New message in Gamma", { action: "open", conversationId: "new" })], icon: 2 },
  { name: "only that something came, when nothing says what",
    notices: [{ conversationId: "nameless" }],
    shown: [about("Open AccordAgents to sync updates.", { action: "sync" })], icon: 1 },
  { name: "a machine that waits for its start, once however often it tried",
    notices: [{ kind: "machine", title: "build-1", body: "Waits for you." }, { kind: "machine", title: "build-1", body: "Waits for you again." }],
    shown: [about("Waits for you again.", { action: "machine" }, "build-1")] }
];

for (const { name, notices, shown, icon } of CASES) {
  test(`a push shows ${name}`, async () => assert.deepEqual(await ring({ b: "Beta" }, notices), { shown, icon }));
}
