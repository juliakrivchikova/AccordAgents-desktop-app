/**
 * What earlier builds of the phone app left on a phone: its key, its pairing,
 * its database and its localStorage as those builds wrote them, laid down
 * before the build under test is opened. Taken from real builds and frozen:
 * phones hold this whatever the app becomes, so nothing here follows the app.
 */
import { createRequire } from "node:module";
import { eventually } from "./phone-browser.mjs";

const { bytesToBase64, enrollHubPhone, sha256Hex } = createRequire(import.meta.url)("../dist/main/shared/hubDeviceClient.js");
const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The database by its version: 5 until 2026-09-21, 6 until 2026-10-28, then 7. */
const storesOf = (version) => ({
  outbox: { keyPath: "eventId", indexes: ["status", "createdAt"] },
  timeline: { keyPath: "id", indexes: ["createdAt", ...(version >= 6 ? ["conversationId"] : [])] },
  meta: { keyPath: "key" }, sealedEnvelopes: { keyPath: "eventId" }, events: { keyPath: "eventId" },
  machineEvents: { keyPath: "eventId" }, machineOutbox: { keyPath: "eventId" }, machineBlobs: { keyPath: "key" },
  ...(version >= 7 ? { sendFailures: { keyPath: "id", autoIncrement: true } } : {})
});

/**
 * Leaves this on the phone and nothing else, on a page of the site that runs
 * none of the app. A key given as text in a record's `sealed` is kept as a
 * key that cannot be read out, as builds since 2026-10-31 keep it.
 */
export async function layDown(page, site, { version, rows = {}, local = {} }) {
  await page.startAt(`${site.origin}/no-such-page`);
  await eventually(() => page.run(() => { if (location.pathname !== "/no-such-page" || document.readyState !== "complete") throw new Error("the empty page is not up"); }));
  await page.cdp.send("Storage.clearDataForOrigin", { origin: site.origin, storageTypes: "all" });
  await page.run(async (see, number, stores, kept, words) => {
    const request = indexedDB.open("accordagents-mobile-control", number);
    request.onupgradeneeded = () => {
      for (const [name, { indexes = [], ...options }] of Object.entries(stores)) {
        const store = request.result.createObjectStore(name, options);
        for (const index of indexes) store.createIndex(index, index, { unique: false });
      }
    };
    const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const seal = async (value) => {
      if (!value || typeof value !== "object") return value;
      if (Array.isArray(value)) return Promise.all(value.map(seal));
      const { sealed, ...rest } = value;
      const key = sealed && await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(sealed), (one) => one.charCodeAt(0)), { name: "Ed25519" }, false, ["sign"]);
      return { ...Object.fromEntries(await Promise.all(Object.entries(rest).map(async ([name, part]) => [name, await seal(part)]))), ...(key ? { privateKey: key } : {}) };
    };
    const records = await seal(kept);
    const tx = db.transaction(Object.keys(stores), "readwrite");
    for (const [name, list] of Object.entries(records)) for (const record of list) tx.objectStore(name).put(record);
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
    for (const [name, value] of Object.entries(words)) localStorage.setItem(`accordagents.mobile.${name}`, typeof value === "string" ? value : JSON.stringify(value));
  }, version, storesOf(version), rows, local);
}

/** A phone an earlier build paired with this server (by this code, or one of its own): known there, with the key and the pairing as that build kept them. */
export async function pairedBefore(hub, { sealed, code }) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const [spki, pkcs8] = await Promise.all([crypto.subtle.exportKey("spki", pair.publicKey), crypto.subtle.exportKey("pkcs8", pair.privateKey)]).then((keys) => keys.map((key) => new Uint8Array(key)));
  const hash = (await sha256Hex(spki)).slice(0, 32);
  const named = { deviceId: `device-${hash}`, keyId: `ed25519-${hash}`, publicKeyDerBase64: bytesToBase64(spki), createdAt: at(9_000) };
  const secret = bytesToBase64(pkcs8);
  const { token } = code || await hub.invite();
  await enrollHubPhone({ hubUrl: hub.base, hubId: hub.hubId, token, identity: { ...named, privateKeyDerBase64: secret }, name: "iPhone" });
  const identity = { ...named, ...(sealed ? { sealed: secret } : { privateKeyDerBase64: secret }) };
  const pairing = { hubUrl: hub.base, hubId: hub.hubId, deviceId: named.deviceId };
  return {
    deviceId: named.deviceId, server: `${hub.hubId}@${hub.base}`,
    meta: [{ key: "hub-identity", ...identity }, { key: "hub-identity-pending", tokenHash: await sha256Hex(token), identity }, { key: "hub-pairing", ...pairing }],
    local: { "hub.v1": { ...pairing, scope: { scope: "device" }, pairedAt: at(9_000), protocol: 2 } }
  };
}

/** A phone paired through the desktop's relay, as builds before 2026-10-25 paired it. Every value it keeps says `mark`. */
export function pairedByRelay(mark) {
  const record = { originId: mark, logScopeId: mark, conversationId: "old" };
  return {
    version: 5,
    rows: {
      meta: [{ key: "mailboxAccess", mailboxId: mark, token: mark, cursor: 7 }, { key: "machine-command-identity", deviceId: mark },
        { key: "machine-access", machines: [mark] }, { key: "machine-run-terminals", runs: [mark] }, { key: `machine-change-order:${mark}:c`, seq: 1 }],
      sealedEnvelopes: [{ eventId: `envelope-${mark}` }], events: [{ eventId: `event-${mark}`, ...record }],
      machineEvents: [{ eventId: `machine-event-${mark}`, ...record }], machineOutbox: [{ eventId: `machine-out-${mark}` }], machineBlobs: [{ key: `blob-${mark}` }],
      outbox: [{ eventId: `waiting-${mark}`, conversationId: "old", kind: "message.created", payload: { content: mark }, status: "waiting-to-sync", createdAt: at(90_000), attempts: 0 }]
    },
    local: { "pairing.v1": { rendezvousId: mark, routingId: mark, relaySealKeyBase64: mark, fingerprint: mark, pairedAt: at(90_000) }, "mailboxCursor.v1": { epoch: mark, cursor: 7 } }
  };
}

/** A message this phone holds and its server has not taken, as the builds since 2026-10-28 queue it: `op` once it was tried. */
export function waitingMessage({ server, chat, id, words, minutes, targets, picture, tried }) {
  const createdAt = at(minutes);
  return {
    eventId: id, conversationId: chat, kind: "message.created", createdAt, order: Date.parse(createdAt) * 1_000, status: "queued", attempts: tried ? 3 : 0, updatedAt: createdAt,
    payload: { content: words, ...(picture ? { attachments: [{ kind: "image", filename: "dot.png", mimeType: "image/png", dataBase64: picture.toString("base64"), sizeBytes: picture.length, width: 1, height: 1 }] } : {}) },
    hub: true, hubServer: server, ops: 3, hubDelivery: { targets, unknownHandles: [], resolved: true },
    ...(tried ? {
      op: { opId: id, conversationId: chat, kind: "message.create", message: { id, role: "user", content: words, createdAt, status: "done",
        metadata: { appMessageSource: "mobile-relay", mobileEventId: id, threadId: id, deliveryTargets: targets } } },
      lastError: "Your server answered 503.", failedAt: createdAt
    } : {})
  };
}

/** Everything the site keeps on this phone, wherever it keeps it: all the words of it, and whether each private key can be read out. */
export const heldByPhone = (page) => page.run(async () => {
  const held = [{ ...localStorage }, { ...sessionStorage }];
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    for (const store of db.objectStoreNames) {
      held.push(await new Promise((resolve, reject) => { const all = db.transaction(store).objectStore(store).getAll(); all.onsuccess = () => resolve(all.result); all.onerror = () => reject(all.error); }));
    }
    db.close();
  }
  const keys = [];
  const words = JSON.stringify(held, (name, value) => {
    if (value instanceof CryptoKey) keys.push(value);
    return value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? btoa(String.fromCharCode(...new Uint8Array(value.buffer || value))) : value;
  });
  return { words, keys: await Promise.all(keys.filter(({ type }) => type === "private").map((key) =>
    crypto.subtle.exportKey("pkcs8", key).then(() => "can be read out", () => "cannot be read out"))) };
});

/** How every Ed25519 private key begins when it is kept as text. */
export const KEY_AS_TEXT = "MC4CAQAwBQYDK2Vw";
