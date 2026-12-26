import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { createDeviceIdentity } from "../../../main/services/deviceIdentity";
import { signHubRequest } from "../../../main/services/hubAuth";
import { StorageService } from "../../../main/services/storage";
import type { HubOp } from "../../../shared/hubOps";
import type { ChatMessage, ChatParticipant } from "../../../shared/types";
import type { UrgentAlertRaised, UrgentAlertSettingsView, UrgentAlertView } from "../../../shared/urgentAlerts";
import { composeHub } from "../../main";
import { ACCOUNT_SID, AUTH_TOKEN, TwilioStandIn } from "./twilioStandIn";

export type Identity = ReturnType<typeof createDeviceIdentity>;

const TELEGRAM = "https://telegram.test";
const TWILIO = "https://twilio.test";
export const BOT_TOKEN = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
export const USER_CHAT = 4242;

function vapid() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: point.toString("base64url"), privateJwk: privateKey.export({ format: "jwk" }) };
}

/** Telegram and Twilio as the server sees them: what it sent, and what the
 *  User does (updates to read, how each call goes). */
function outside(twilio: TwilioStandIn) {
  const sent: Array<{ chatId: number; text: string; buttons: string[]; messageId: number }> = [];
  const edits: Array<{ messageId: number; text: string; buttons: string[] }> = [];
  const answers: string[] = [];
  let updates: unknown[] = [];
  let nextUpdate = 1;
  let nextMessage = 100;
  /** Telegram answers "too many requests" to this many sends first. */
  const throttle = { sends: 0 };
  /** `blocked`: she blocked the bot, so Telegram refuses messages to her. */
  const faults = { blocked: false, sendDelayMs: 0 };
  const buttonsOf = (markup: unknown) => ((markup as { inline_keyboard?: Array<Array<{ callback_data: string }>> } | undefined)?.inline_keyboard ?? [])
    .flat().map((button) => button.callback_data);
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(TELEGRAM)) {
      const method = url.split("/").pop() ?? "";
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
      if (!url.includes(`/bot${BOT_TOKEN}/`)) return new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }), { status: 401 });
      if (method === "getMe") return ok({ id: 1, is_bot: true, username: "svetlana_accord_bot", first_name: "Accord" });
      if (method === "deleteWebhook") return ok(true);
      if (method === "getUpdates") {
        const offset = typeof body.offset === "number" ? body.offset : 0;
        const ready = updates.filter((update) => (update as { update_id: number }).update_id >= offset);
        if (!ready.length) await new Promise((resolve) => setTimeout(resolve, 30));
        updates = updates.filter((update) => (update as { update_id: number }).update_id >= offset);
        return ok(ready);
      }
      if (method === "sendMessage") {
        // Decided when the message arrives; the answer may come back late.
        const blockedNow = faults.blocked;
        if (faults.sendDelayMs) await new Promise((resolve) => setTimeout(resolve, faults.sendDelayMs));
        if (blockedNow) return new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }), { status: 403 });
        if (throttle.sends > 0) {
          throttle.sends -= 1;
          return new Response(JSON.stringify({ ok: false, error_code: 429, description: "Too Many Requests: retry after 1" }), { status: 429 });
        }
        const messageId = ++nextMessage;
        sent.push({ chatId: Number(body.chat_id), text: String(body.text), buttons: buttonsOf(body.reply_markup), messageId });
        return ok({ message_id: messageId });
      }
      if (method === "editMessageText") {
        edits.push({ messageId: Number(body.message_id), text: String(body.text), buttons: buttonsOf(body.reply_markup) });
        return ok(true);
      }
      if (method === "answerCallbackQuery") {
        answers.push(String(body.text ?? ""));
        return ok(true);
      }
      return new Response(JSON.stringify({ ok: false, error_code: 404, description: "Not Found" }), { status: 404 });
    }
    if (url.startsWith(TWILIO)) return twilio.answer(url, init);
    return new Response("", { status: 201 });
  }) as typeof fetch;
  const pushUpdate = (update: Record<string, unknown>) => {
    updates.push({ update_id: nextUpdate++, ...update });
  };
  const start = (code?: string, chat = USER_CHAT) => pushUpdate({ message: { message_id: 1, chat: { id: chat, first_name: "Svetlana" }, from: { id: chat, first_name: "Svetlana" }, text: code ? `/start ${code}` : "/start" } });
  const press = (data: string, messageId: number) => pushUpdate({ callback_query: { id: `cb-${nextUpdate}`, from: { id: USER_CHAT }, data, message: { message_id: messageId, chat: { id: USER_CHAT } } } });
  return { fetchImpl, sent, edits, answers, throttle, faults, start, press, twilio, calls: twilio.calls };
}

export const member: ChatParticipant = { id: "p-taylor", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code" };
export const cloudMember: ChatParticipant = { id: "p-box", handle: "box", roleConfigId: "software-engineer", kind: "claude-code", homeMachineId: "m-1" };

export async function hub(t: TestContext, options: { dir?: string; minuteMs?: number; clock?: { shift: number }; testPlacedMs?: number; callLostMs?: number; owner?: Identity; twilio?: TwilioStandIn } = {}) {
  const dir = options.dir ?? await mkdtemp(path.join(tmpdir(), "accord-hub-alerts-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const owner = options.owner ?? createDeviceIdentity(new Date().toISOString());
  if (!options.owner) {
    await storage.hub().setOwner({ deviceId: owner.originId, publicKeyDerBase64: owner.publicKeyDerBase64, name: "Mac", addedAt: new Date().toISOString() });
  }
  const world = outside(options.twilio ?? new TwilioStandIn());
  const composed = composeHub({
    storage, hubId: "hub-alerts-test", version: "test", keys: vapid(), log: () => undefined, fetchImpl: world.fetchImpl, pushDebounceMs: 50,
    alerts: {
      telegramBaseUrl: TELEGRAM, twilioBaseUrl: TWILIO, callPollMs: 20, callRetryMs: 120, callLostMs: 600, minuteMs: 150, telegramWaitSeconds: 1, telegramRetryMs: 20,
      ...(options.minuteMs ? { minuteMs: options.minuteMs } : {}),
      ...(options.testPlacedMs ? { testPlacedMs: options.testPlacedMs } : {}),
      ...(options.callLostMs ? { callLostMs: options.callLostMs } : {}),
      ...(options.clock ? { now: () => new Date(Date.now() + options.clock!.shift) } : {})
    }
  });
  const http = await composed.server.listenHttp(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await composed.close();
  };
  t.after(async () => {
    await close();
    if (!options.dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const call = async <T = unknown>(identity: Identity, method: string, pathWithQuery: string, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const response = await fetch(`${base}${pathWithQuery}`, {
      method,
      headers: { authorization: signHubRequest(identity, { method, pathWithQuery, body: text }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: text })
    });
    return { status: response.status, body: await response.json() as T };
  };
  const alerts = <T>(identity: Identity, request: Record<string, unknown>) =>
    call<{ ok: boolean; value?: T; error?: { code: string; message: string } }>(identity, "POST", "/v3/alerts", request).then((answer) => answer.body);
  return { ...composed, dir, storage, owner, base, call, alerts, world, close };
}

export type Hub = Awaited<ReturnType<typeof hub>>;

export async function seedChat(h: Hub, extra: ChatParticipant[] = []) {
  const op: HubOp = { opId: `op-${randomBytes(4).toString("hex")}`, kind: "conversation.create", conversationId: "chat-1",
    conversation: { title: "Deploy monitoring", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [member, ...extra] } } };
  const answer = await h.call(h.owner, "POST", "/v3/ops", { ops: [op] });
  assert.equal(answer.status, 200);
}

export async function until<T>(read: () => Promise<T | undefined> | T | undefined, what: string, ms = 4_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** The alert's card as the server holds it in the chat. */
export async function card(h: Hub, alertId: string): Promise<ChatMessage | undefined> {
  const chat = await h.storage.getConversation("chat-1");
  return chat?.messages.find((message) => message.metadata?.urgentAlert?.id === alertId);
}

export async function stateOf(h: Hub, alertId: string): Promise<UrgentAlertView | undefined> {
  return (await card(h, alertId))?.metadata?.urgentAlert;
}

export async function connectTelegram(h: Hub) {
  const connected = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "telegram.connect", token: BOT_TOKEN });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  assert.equal(connected.value?.telegram?.botUsername, "svetlana_accord_bot");
  assert.equal(connected.value?.telegram?.step, "start");
  const code = connected.value?.telegram?.startCode;
  assert.ok(code, "a one-time Start code");
  // Someone who found the bot connects nobody.
  h.world.start(undefined, 777);
  await until(() => h.world.sent.find((item) => item.chatId === 777), "the stranger to be told how to connect");
  assert.equal((await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.step, "start");
  h.world.start(code);
  const test = await until(() => h.world.sent.find((item) => item.buttons.some((data) => data.startsWith("test:"))), "the test message");
  h.world.press(test.buttons[0], test.messageId);
  await until(async () => (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.connected, "Telegram to connect");
}

export async function connectPhone(h: Hub) {
  const checked = await h.alerts<{ trial: boolean; numbers: string[] }>(h.owner, { action: "phone.check", accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN });
  assert.deepEqual(checked.value, { accountName: "My first account", trial: true, numbers: ["+14155550134"], verified: ["+35799000222"] });
  const saved = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "phone.save", accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, from: "+14155550134", to: "+357 99 000 222" });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(saved.value?.phone, { from: "+14155550134", to: "+35799000222", trial: true, accountName: "My first account" });
  await h.alerts(h.owner, { action: "wait", minutes: 1 });
}

export async function raise(h: Hub, identity: Identity, text = "Production deploy failed: 3 of 4 instances fail health checks.", participantId = member.id) {
  return h.alerts<UrgentAlertRaised>(identity, { action: "raise", conversationId: "chat-1", participantId, text, requestId: randomBytes(6).toString("hex") });
}

/** The alert once it is in a state. */
export function reaches(h: Hub, alertId: string, state: UrgentAlertView["state"], ms?: number): Promise<UrgentAlertView> {
  return until(async () => { const view = await stateOf(h, alertId); return view?.state === state ? view : undefined; }, `the alert to be ${state}`, ms);
}

export async function settingsOf(h: Hub): Promise<UrgentAlertSettingsView | undefined> {
  return (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value;
}
