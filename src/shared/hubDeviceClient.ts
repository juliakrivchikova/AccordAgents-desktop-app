/**
 * One of the User's devices talking to her server with nothing but WebCrypto
 * and fetch: the phone's app and its service worker. Every request is
 * signed with the same bytes the desktop signs (hubRequestSigningText), so
 * the server checks a phone's request exactly as it checks the desktop's.
 * What the phone writes travels as the server's operations (Д1, Д10): no
 * record carries a signature of its own, only the request that carries it.
 */

import {
  HUB_AUTH_SCHEME,
  hubBlobFragmentPath,
  hubPhoneEnrollmentSigningText,
  hubRequestSigningText,
  type HubHealth,
  type HubPhoneEnrollResponse,
  type HubPhoneEnrollment
} from "./hubProtocol";
import { HUB_OPS_PATH, type HubOp, type HubOpsResponse } from "./hubOps";
// The turn a User's message asks of each member it names: the phone names
// it in Stop before anyone took it, so it must be built exactly the same way.
export { hubTurnRunId, HUB_OP_MAX_BYTES, HUB_OPS_MAX_PER_REQUEST } from "./hubOps";

/** The fragment size every device splits a large body by. */
export const HUB_CLIENT_BLOB_FRAGMENT_BYTES = 384 * 1024;

export interface HubDeviceIdentity {
  deviceId: string;
  keyId: string;
  publicKeyDerBase64: string;
  /** The private key as the browser keeps it (a non-extractable CryptoKey):
   *  it signs, and no script can read it out, so a script that ever ran on
   *  the phone's site cannot carry the key away. */
  privateKey?: unknown;
  /** The same key as text, as phones paired before kept it. Read only to
   *  turn it into `privateKey` (sealHubDeviceIdentity), then dropped. */
  privateKeyDerBase64?: string;
  createdAt: string;
}

/** What signing needs of an identity: its key, in either form. */
export type HubSigningKey = Pick<HubDeviceIdentity, "privateKey" | "privateKeyDerBase64">;


export interface HubBlobReference {
  type: "device.event.blob";
  blobHash: string;
  byteLength: number;
  fragments: number;
}

/** A failure that says nothing about the request: no answer came. A request
 *  that ran out of time says so (`timedOut`): the server may have taken it. */
export class HubUnreachableError extends Error {
  readonly unreachable = true;
  constructor(message: string, readonly timedOut = false) {
    super(message);
  }
}

export class HubAnswerError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`The server answered ${status}.`);
  }
}

/** The slice of WebCrypto this needs, described structurally so it compiles
 *  for the Node main process (tests) and the browser alike. */
interface WebSubtle {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
  generateKey(algorithm: { name: string }, extractable: boolean, usages: string[]): Promise<unknown>;
  exportKey(format: "spki" | "pkcs8", key: unknown): Promise<ArrayBuffer>;
  importKey(format: "pkcs8", keyData: Uint8Array, algorithm: { name: string }, extractable: boolean, usages: string[]): Promise<unknown>;
  sign(algorithm: { name: string }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

interface WebCrypto {
  subtle?: WebSubtle;
  getRandomValues<T extends Uint8Array>(array: T): T;
}

function webCrypto(): WebCrypto {
  const crypto = (globalThis as { crypto?: WebCrypto }).crypto;
  if (!crypto?.subtle) throw new Error("This browser has no WebCrypto.");
  return crypto;
}

function subtle(): WebSubtle {
  return webCrypto().subtle!;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function base64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const encoder = new TextEncoder();

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const digest = new Uint8Array(await subtle().digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A new signing identity: an Ed25519 key, named as every device names one.
 *  The private half is made non-extractable: it is kept as the key object
 *  itself (IndexedDB stores it as it is) and never exists as text. */
export async function createHubDeviceIdentity(): Promise<HubDeviceIdentity> {
  let pair: { publicKey: unknown; privateKey: unknown };
  try {
    pair = await subtle().generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as { publicKey: unknown; privateKey: unknown };
  } catch {
    throw new Error("This phone's browser cannot make the key it pairs with (Ed25519). Update iOS or the browser, then pair again.");
  }
  // The public half of a pair is always extractable, whatever was asked.
  const spki = new Uint8Array(await subtle().exportKey("spki", pair.publicKey));
  const hash = await sha256Hex(spki);
  return {
    deviceId: `device-${hash.slice(0, 32)}`,
    keyId: `ed25519-${hash.slice(0, 32)}`,
    publicKeyDerBase64: bytesToBase64(spki),
    privateKey: pair.privateKey,
    createdAt: new Date().toISOString()
  };
}

/**
 * The same identity with its key kept as phones keep keys now: a key held as
 * text (a phone paired before) is imported once as a non-extractable key and
 * the text is left out. The key itself is the same, so the server, the
 * roster and the pairing stay as they are; nothing has to be paired again.
 * An identity already in that form is returned as it is.
 */
export async function sealHubDeviceIdentity<T extends HubSigningKey>(identity: T): Promise<Omit<T, "privateKeyDerBase64"> & { privateKey: unknown }> {
  const { privateKeyDerBase64, ...rest } = identity;
  if (identity.privateKey) return { ...rest, privateKey: identity.privateKey };
  if (!privateKeyDerBase64) throw new Error("This identity has no key.");
  const privateKey = await subtle().importKey("pkcs8", base64ToBytes(privateKeyDerBase64), { name: "Ed25519" }, false, ["sign"]);
  return { ...rest, privateKey };
}

const keyCache = new Map<string, Promise<unknown>>();

function signingKey(identity: HubSigningKey): Promise<unknown> {
  if (identity.privateKey) return Promise.resolve(identity.privateKey);
  const text = identity.privateKeyDerBase64;
  if (!text) return Promise.reject(new Error("This phone has lost its pairing key. Pair it again."));
  const cached = keyCache.get(text);
  if (cached) return cached;
  const key = subtle().importKey("pkcs8", base64ToBytes(text), { name: "Ed25519" }, false, ["sign"]);
  keyCache.set(text, key);
  if (keyCache.size > 4) keyCache.delete(keyCache.keys().next().value!);
  return key;
}

async function sign(identity: HubSigningKey, text: string): Promise<Uint8Array> {
  return new Uint8Array(await subtle().sign({ name: "Ed25519" }, await signingKey(identity), encoder.encode(text)));
}

/** The device's signature under a text, as hubAuth.verifyHubText reads it. */
export async function signHubTextWeb(identity: HubSigningKey, text: string): Promise<string> {
  return bytesToBase64(await sign(identity, text));
}

/** The Authorization header of one request, as hubAuth.signHubRequest makes it. */
export async function signHubRequestWeb(identity: Pick<HubDeviceIdentity, "deviceId"> & HubSigningKey, request: {
  method: string;
  pathWithQuery: string;
  body?: Uint8Array | string;
  now?: number;
}): Promise<string> {
  const timestampMs = request.now ?? Date.now();
  const nonce = base64Url(webCrypto().getRandomValues(new Uint8Array(12)));
  const text = hubRequestSigningText({
    method: request.method,
    pathWithQuery: request.pathWithQuery,
    timestampMs,
    nonce,
    bodySha256Hex: await sha256Hex(request.body ?? "")
  });
  return `${HUB_AUTH_SCHEME} ${identity.deviceId}.${timestampMs}.${nonce}.${base64Url(await sign(identity, text))}`;
}

/** Pairs a phone with the server: shows the invite's token and signs the
 *  acceptance with the phone's own key. */
export async function enrollHubPhone(options: {
  hubUrl: string;
  hubId: string;
  token: string;
  identity: HubDeviceIdentity;
  name: string;
  fetchImpl?: typeof fetch;
}): Promise<HubPhoneEnrollResponse> {
  const enrollment: HubPhoneEnrollment = {
    version: 1,
    hubId: options.hubId,
    tokenHash: await sha256Hex(options.token),
    deviceId: options.identity.deviceId,
    publicKeyDerBase64: options.identity.publicKeyDerBase64,
    name: options.name,
    enrolledAt: new Date().toISOString()
  };
  const signature = bytesToBase64(await sign(options.identity, hubPhoneEnrollmentSigningText(enrollment)));
  const response = await reach(options.fetchImpl ?? fetch, `${withoutEndSlashes(options.hubUrl)}/v1/phone/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: options.token, enrollment, signature }),
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new HubAnswerError(response.status, await response.text().catch(() => ""));
  return bodyOf(response);
}

/** An address without the slashes at its end. Not by an expression: a run of slashes in the middle of a hostile link would hold the phone for seconds. */
export function withoutEndSlashes(url: string): string {
  let end = url.length;
  while (url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
}

/** `AbortSignal.any` came to phones only with iOS 17.4. */
const endedBy = (timeoutMs: number, stop?: AbortSignal): AbortSignal => {
  const timeout = AbortSignal.timeout(timeoutMs);
  // One that has already ended tells nobody any more.
  if (!stop || stop.aborted) return stop ?? timeout;
  const either = new AbortController();
  // `stop` outlives many requests: each lets go of it at its own timeout at the latest.
  for (const signal of [timeout, stop]) signal.addEventListener("abort", () => either.abort(signal.reason), { signal: either.signal });
  return either.signal;
};

const reach = (fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> => reached(() => fetchImpl(url, init));

/** The connection can also drop while the answer comes, or something before the server (a proxy's page) can answer in its place. */
const bodyOf = async <T>(response: Response): Promise<T> => {
  const text = await reached(() => response.text());
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HubUnreachableError("The server could not be reached: something else answered at its address");
  }
};

async function reached<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    const name = (error as { name?: unknown } | undefined)?.name;
    const timedOut = name === "TimeoutError" || name === "AbortError";
    throw new HubUnreachableError(timedOut ? "The server did not answer in time." : `The server could not be reached: ${error instanceof Error ? error.message : String(error)}`, timedOut);
  }
}

/** Signed requests of one device to the User's server. */
export function createHubDeviceClient(options: {
  hubUrl: string;
  identity: () => Promise<Pick<HubDeviceIdentity, "deviceId"> & HubSigningKey>;
  fetchImpl?: typeof fetch;
}) {
  const base = withoutEndSlashes(options.hubUrl);
  const fetchImpl = (): typeof fetch => options.fetchImpl ?? fetch.bind(globalThis);

  async function request(method: string, pathWithQuery: string, body?: Uint8Array | string, init: { timeoutMs?: number; stop?: AbortSignal; contentType?: string } = {}): Promise<Response> {
    const identity = await options.identity();
    const authorization = await signHubRequestWeb(identity, { method, pathWithQuery, body: body ?? "" });
    const response = await reach(fetchImpl(), `${base}${pathWithQuery}`, {
      method,
      headers: { authorization, ...(init.contentType ? { "content-type": init.contentType } : {}) },
      ...(body !== undefined ? { body: body as never } : {}),
      cache: "no-store",
      signal: endedBy(init.timeoutMs ?? 20_000, init.stop)
    } as RequestInit);
    if (!response.ok) throw new HubAnswerError(response.status, await response.text().catch(() => ""));
    return response;
  }

  function query(path: string, params?: Record<string, string | number | undefined | null>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
    }
    const text = search.toString();
    return text ? `${path}?${text}` : path;
  }

  return {
    hubUrl: base,
    async health(): Promise<HubHealth> {
      const response = await reach(fetchImpl(), `${base}/v1/health`, { cache: "no-store", signal: AbortSignal.timeout(15_000) } as RequestInit);
      if (!response.ok) throw new HubAnswerError(response.status, await response.text().catch(() => ""));
      return bodyOf(response);
    },
    async getJson<T = unknown>(path: string, params?: Record<string, string | number | undefined | null>, init?: { timeoutMs?: number; stop?: AbortSignal }): Promise<T> {
      return bodyOf(await request("GET", query(path, params), undefined, init));
    },
    async postJson<T = unknown>(path: string, body: unknown, init?: { timeoutMs?: number }): Promise<T> {
      return bodyOf(await request("POST", path, JSON.stringify(body), { ...init, contentType: "application/json" }));
    },
    /** Writes operations to the server; it answers each one (accepted, a
     *  duplicate of one it already took, or rejected with its reason). */
    async postOps(ops: HubOp[], init?: { timeoutMs?: number }): Promise<HubOpsResponse> {
      return bodyOf(await request("POST", HUB_OPS_PATH, JSON.stringify({ ops }), { contentType: "application/json", timeoutMs: init?.timeoutMs ?? 30_000 }));
    },
    /** Puts bytes on the server as a body named by its hash. */
    async uploadBlob(bytes: Uint8Array): Promise<HubBlobReference> {
      const reference: HubBlobReference = {
        type: "device.event.blob",
        blobHash: `sha256:${await sha256Hex(bytes)}`,
        byteLength: bytes.length,
        fragments: Math.max(1, Math.ceil(bytes.length / HUB_CLIENT_BLOB_FRAGMENT_BYTES))
      };
      for (let index = 0; index < reference.fragments; index += 1) {
        const part = bytes.subarray(index * HUB_CLIENT_BLOB_FRAGMENT_BYTES, Math.min(bytes.length, (index + 1) * HUB_CLIENT_BLOB_FRAGMENT_BYTES));
        await bodyOf(await request("PUT", hubBlobFragmentPath(reference, index), part, { contentType: "application/octet-stream", timeoutMs: 60_000 }));
      }
      return reference;
    },
    async registerPushSubscription(subscription: unknown): Promise<void> {
      await bodyOf(await request("POST", "/v1/push-subscription", JSON.stringify({ subscription }), { contentType: "application/json" }));
    },
    async vapidKey(): Promise<string> {
      const response = await reach(fetchImpl(), `${base}/v1/push/vapid`, { cache: "no-store", signal: AbortSignal.timeout(15_000) } as RequestInit);
      if (!response.ok) throw new HubAnswerError(response.status, "");
      const body = await bodyOf<{ publicKey?: string }>(response);
      if (!body.publicKey) throw new Error("The server has no push key.");
      return body.publicKey;
    }
  };
}

export type HubDeviceClient = ReturnType<typeof createHubDeviceClient>;
