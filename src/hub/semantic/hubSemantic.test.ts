import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceIdentity } from "../../main/services/deviceIdentity";
import { signHubRequest } from "../../main/services/hubAuth";
import { StorageService } from "../../main/services/storage";
import type { HubOp } from "../../shared/hubOps";
import type { ChatSearchValue, MemoryIndexValue, MemoryNote, MemoryPickValue, MemoryResult, MemorySearchValue, SemanticSettingsView } from "../../shared/memory";
import type { ChatMessage, ChatParticipant } from "../../shared/types";
import { composeHub } from "../main";

/**
 * Search by meaning on the User's server, put together as the program is,
 * with OpenAI played by a stand-in: a print is a few topics a text speaks
 * of (in any language), so what is close in meaning is known in advance.
 */

const TOPICS = [
  ["release", "релиз", "выпуст", "выкат", "deploy", "beta", "бет"],
  ["lunch", "обед", "кофе", "eat"],
  ["alert", "тревог", "telegram", "звон", "phone"]
];
/** What the stand-in translator says; any other text comes back as it is. */
const TRANSLATIONS: Record<string, string> = {
  "давай опубликуем новую сборку": "let's put out the new beta build",
  "давай опубликуем свежую сборку": "let's put out the fresh beta build"
};
const GOOD_KEY = `sk-proj-${"a".repeat(40)}`;
const REFUSED_KEY = `sk-proj-${"r".repeat(40)}`;

function fakePrint(text: string): number[] {
  const print = new Array<number>(1536).fill(0);
  const lower = text.toLowerCase();
  TOPICS.forEach((words, index) => { if (words.some((word) => lower.includes(word))) print[index * 10] = 1; });
  // A little of each text's own, so unrelated texts are not all alike.
  let hash = 0;
  for (const character of lower) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  print[300 + (hash % 50)] += 0.2;
  return print;
}

function openAi() {
  const state = { calls: 0, inputs: 0, translated: 0, down: false, translateDown: false, englishPrintDown: false, refuseAll: false, keys: new Set<string>() };
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const text = String(url);
    if (!text.startsWith("https://api.openai.com/")) return new Response("{}", { status: 200 });
    const key = String((init?.headers as Record<string, string>).authorization ?? "").replace(/^Bearer /, "");
    state.keys.add(key);
    state.calls += 1;
    if (state.down) return new Response(JSON.stringify({ error: { message: "Server error" } }), { status: 500 });
    if (key === REFUSED_KEY || state.refuseAll) return new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${key.slice(0, 8)}****` } }), { status: 401 });
    if (text.endsWith("/v1/chat/completions")) {
      if (state.translateDown) return new Response(JSON.stringify({ error: { message: "Server error" } }), { status: 500 });
      const asked = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role: string; content: string }> };
      assert.equal(asked.model, "gpt-5.4-nano");
      const message = asked.messages.at(-1)?.content ?? "";
      state.translated += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: TRANSLATIONS[message] ?? message } }] }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body)) as { input: string[]; model: string; dimensions: number };
    assert.equal(body.model, "text-embedding-3-small");
    if (body.input.some((input) => input.includes("UNPRINTABLE"))) return new Response(JSON.stringify({ error: { message: "Invalid input" } }), { status: 400 });
    if (state.englishPrintDown && body.input.some((input) => input.includes("fresh beta build"))) return new Response(JSON.stringify({ error: { message: "Server error" } }), { status: 500 });
    state.inputs += body.input.length;
    return new Response(JSON.stringify({ data: body.input.map((input, index) => ({ index, embedding: fakePrint(input) })) }), { status: 200 });
  }) as typeof fetch;
  return { state, fetchImpl };
}

function vapid() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: point.toString("base64url"), privateJwk: privateKey.export({ format: "jwk" }) };
}

type DeviceIdentity = ReturnType<typeof createDeviceIdentity>;

const taylor: ChatParticipant = { id: "p-taylor", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code" };
const CHAT_A = "chat-accord-a";
const CHAT_B = "chat-accord-b";
const CHAT_C = "chat-other";

async function hub(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-semantic-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const owner = createDeviceIdentity(new Date().toISOString());
  await storage.hub().setOwner({ deviceId: owner.originId, publicKeyDerBase64: owner.publicKeyDerBase64, name: "Mac", addedAt: new Date().toISOString() });
  const ai = openAi();
  const composed = composeHub({ storage, hubId: "hub-semantic-test", version: "test", keys: vapid(), log: () => undefined, fetchImpl: ai.fetchImpl });
  const http = await composed.server.listenHttp(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  t.after(async () => {
    await composed.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const call = async (identity: DeviceIdentity, method: string, pathWithQuery: string, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const response = await fetch(`${base}${pathWithQuery}`, {
      method,
      headers: { authorization: signHubRequest(identity, { method, pathWithQuery, body: text }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: text })
    });
    return { status: response.status, text: await response.text() };
  };
  const memory = async <T>(request: Record<string, unknown>): Promise<MemoryResult<T>> => {
    const answer = await call(owner, "POST", "/v3/memory", request);
    assert.equal(answer.status, 200, answer.text);
    return JSON.parse(answer.text) as MemoryResult<T>;
  };
  const ok = async <T>(request: Record<string, unknown>): Promise<T> => {
    const answer = await memory<T>(request);
    assert.ok(answer.ok, JSON.stringify(answer));
    return answer.value;
  };
  const write = async (...ops: HubOp[]) => {
    const answer = await call(owner, "POST", "/v3/ops", { ops });
    assert.equal(answer.status, 200, answer.text);
  };
  for (const [id, repoPath, title] of [[CHAT_A, "/work/accord", "Plans"], [CHAT_B, "/work/accord", "Releases"], [CHAT_C, "/work/other", "Other project"]]) {
    await write({ opId: randomUUID(), kind: "conversation.create", conversationId: id,
      conversation: { title, kind: "chat", repoPath, createdAt: new Date().toISOString(), metadata: { participants: [taylor] } } } as HubOp);
  }
  const say = async (conversationId: string, content: string, role: "user" | "participant" = "user", createdAt = new Date().toISOString()) => {
    const message: ChatMessage = role === "user"
      ? { id: randomUUID(), role, content, createdAt, status: "done" }
      : { id: randomUUID(), role, participantId: taylor.id, participantLabel: "taylor", content, createdAt, status: "done" };
    await write({ opId: message.id, kind: "message.create", conversationId, message } as HubOp);
    return message;
  };
  const member = { conversationId: CHAT_A, participantId: taylor.id };
  return { ai, call, memory, ok, say, write, member, owner, storage };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${JSON.stringify(value).slice(0, 1000)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test("with the User's key the server finds notes and messages by meaning and picks notes that fit a message; without it, by words", async (t) => {
  const h = await hub(t);
  const note = (title: string, body: string) => h.ok<MemoryNote>({ action: "write", ...h.member, requestId: randomUUID(), kind: "runbook", scope: "project", title, body, tags: [] });
  const release = await note("Shipping the beta", "Run the Release workflow on GitHub, then check the update feed.");
  await note("Lunch places", "Where the team eats on Fridays.");
  await note("Urgent alerts", "Telegram first, then the phone rings.");
  await h.say(CHAT_A, "Let's deploy the beta tonight.");
  await h.say(CHAT_B, "The beta release went out; the feed shows it.", "participant");
  await h.say(CHAT_B, "Lunch at noon?");
  await h.say(CHAT_C, "Deploy the other project's beta.");
  // One text OpenAI will not print: skipped, the rest of its batch printed.
  await h.say(CHAT_C, "UNPRINTABLE line.");

  // No key: nothing is picked, the list is as before, and chats are searched by words.
  assert.deepEqual(await h.ok<SemanticSettingsView>({ action: "semantic-settings" }), { keySet: false });
  assert.deepEqual(await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text: "release the beta" }), { enabled: false, notes: [] });
  const listed = await h.ok<MemoryIndexValue>({ action: "index", ...h.member, picks: true });
  assert.equal(listed.notes.length, 3);
  assert.equal(listed.picks, undefined);
  const byWords = await h.ok<ChatSearchValue>({ action: "chat-search", ...h.member, query: "deployment beta" });
  assert.equal(byWords.ranking, "any-word");
  // Only this project's chats, the member's own included and marked (the
  // User, 2026-12-01: after a compaction its older messages are out of its
  // context); not the other project's.
  assert.deepEqual(byWords.hits.map((hit) => hit.chatTitle).sort(), ["Plans", "Releases"]);
  const own = byWords.hits.find((hit) => hit.chatTitle === "Plans")!;
  const other = byWords.hits.find((hit) => hit.chatTitle === "Releases")!;
  assert.equal(own.thisChat, true);
  assert.match(own.snippet, /deploy the beta tonight/);
  assert.equal(other.thisChat, undefined);
  assert.equal(other.author, "taylor");
  assert.match(other.snippet, /beta release went out/);
  assert.match(JSON.stringify(await h.memory({ action: "chat-search", ...h.member })), /Give query: what to look for/);

  // The key: checked with OpenAI first, kept on the server, never given back.
  assert.match(JSON.stringify(await h.memory({ action: "semantic-key", key: "nope" })), /doesn't look like an OpenAI API key/);
  const refused = JSON.stringify(await h.memory({ action: "semantic-key", key: REFUSED_KEY }));
  assert.match(refused, /OpenAI refused the key/);
  assert.ok(!refused.includes(REFUSED_KEY.slice(8)));
  // Never in an address, where logs keep it (nor a message's whole text).
  assert.equal((await h.call(h.owner, "GET", `/v3/memory?${new URLSearchParams({ request: JSON.stringify({ action: "semantic-key", key: GOOD_KEY }) })}`)).status, 400);
  assert.equal((await h.call(h.owner, "GET", `/v3/memory?${new URLSearchParams({ request: JSON.stringify({ action: "pick", ...h.member, text: "x" }) })}`)).status, 400);
  const set = await h.memory<SemanticSettingsView>({ action: "semantic-key", key: GOOD_KEY });
  assert.ok(set.ok && set.value.keySet);
  assert.ok(!JSON.stringify(set).includes(GOOD_KEY));
  // Old notes and messages are printed in the background (system lines and the other project's too: search filters by project).
  const view = await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.catchingUp === false);
  assert.equal(view.notesPrinted, 3);
  assert.equal(view.messagesPrinted, 4);
  assert.ok(!JSON.stringify(view).includes(GOOD_KEY));

  // Memory by meaning: Russian words the note does not hold find it first, with a passage.
  const found = await h.ok<MemorySearchValue>({ action: "search", ...h.member, query: "выкатка новой версии" });
  assert.equal(found.ranking, "meaning");
  assert.equal(found.notes[0]?.title, "Shipping the beta");
  assert.match(found.notes[0]?.snippet ?? "", /Release workflow/);
  assert.equal(found.notes.length, 1);

  // A message about releasing gets the release note; one about nothing gets none; a note given already is not given again.
  const picked = await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text: "давай выпустим бету сегодня" });
  assert.deepEqual(picked.notes.map((item) => item.title), ["Shipping the beta"]);
  assert.equal(picked.enabled, true);
  assert.deepEqual((await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text: "я дома" })).notes, []);
  assert.deepEqual((await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text: "release it", shown: [{ id: release.id, version: release.version }] })).notes, []);
  // Words no note shares are found in English (whatever the language); a
  // message already in English is not printed twice.
  const titlesOf = async (text: string) => (await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text })).notes.map((item) => item.title);
  const printedBefore = h.ai.state.inputs;
  assert.deepEqual(await titlesOf("давай опубликуем новую сборку"), ["Shipping the beta"]);
  assert.equal(h.ai.state.inputs - printedBefore, 2);
  const englishBefore = h.ai.state.inputs;
  await titlesOf("put it out now");
  assert.equal(h.ai.state.inputs - englishBefore, 1);
  // No translation: the message as written is searched, and picks go on.
  h.ai.state.translateDown = true;
  assert.deepEqual(await titlesOf("давай опубликуем другую сборку"), []);
  assert.deepEqual(await titlesOf("давай выпустим бету завтра"), ["Shipping the beta"]);
  h.ai.state.translateDown = false;
  assert.equal((await h.ok<SemanticSettingsView>({ action: "semantic-settings" })).keyError, undefined);
  // Its English not printed: that message is searched as written, and
  // search by meaning goes on for the next one (no back-off for it).
  h.ai.state.englishPrintDown = true;
  assert.deepEqual(await titlesOf("давай опубликуем свежую сборку"), []);
  assert.deepEqual(await titlesOf("давай выпустим бету послезавтра"), ["Shipping the beta"]);
  h.ai.state.englishPrintDown = false;
  // The list at a session's start gives way to the picks, for an app that adds them.
  const index = await h.ok<MemoryIndexValue>({ action: "index", ...h.member, picks: true });
  assert.deepEqual(index.notes, []);
  assert.equal(index.picks, true);
  assert.equal(index.more, 3);
  assert.equal((await h.ok<MemoryIndexValue>({ action: "index", ...h.member })).notes.length, 3);
  // An app that asks for every note (`full`) gets the list with picks on too.
  const full = await h.ok<MemoryIndexValue>({ action: "index", ...h.member, picks: true, full: true });
  assert.deepEqual([full.notes.length, full.more, full.picks, full.full], [3, 0, true, true]);

  // Chats by meaning: Russian finds the English messages, only in this project, this chat's marked.
  const chats = await h.ok<ChatSearchValue>({ action: "chat-search", ...h.member, query: "выкатка" });
  assert.equal(chats.ranking, "meaning");
  assert.deepEqual(chats.hits.map((hit) => hit.chatTitle).sort(), ["Plans", "Releases"]);
  assert.deepEqual(chats.hits.map((hit) => [hit.chatTitle, hit.thisChat === true]).sort(), [["Plans", true], ["Releases", false]]);

  // A chat moved to the server is found; a message removed, or a chat
  // deleted, is not.
  const moved: ChatMessage = { id: randomUUID(), role: "user", content: "Ship the beta from the moved chat.", createdAt: new Date().toISOString(), status: "done" };
  await h.write({ opId: randomUUID(), kind: "chat.import", conversationId: "chat-moved",
    conversation: { title: "Moved", kind: "chat", repoPath: "/work/accord", createdAt: new Date().toISOString(), metadata: { participants: [taylor] } },
    messages: [moved], order: [moved.id] } as HubOp);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.messagesPrinted === 5);
  assert.ok((await h.ok<ChatSearchValue>({ action: "chat-search", ...h.member, query: "выкатка" })).hits.some((hit) => hit.chatTitle === "Moved"));
  await h.write({ opId: randomUUID(), kind: "conversation.delete", conversationId: "chat-moved" } as HubOp);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.messagesPrinted === 4);
  const lunchLine = await h.say(CHAT_C, "Lunch at the canteen.");
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.messagesPrinted === 5);
  await h.write({ opId: randomUUID(), kind: "message.remove", conversationId: CHAT_C, messageId: lunchLine.id } as HubOp);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.messagesPrinted === 4);

  // A new message is printed as it comes; hidden later, it is no longer found.
  const rang = await h.say(CHAT_B, "Telegram alert rang my phone twice.");
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.messagesPrinted === 5);
  const alerts = await h.ok<ChatSearchValue>({ action: "chat-search", ...h.member, query: "тревога звонок", limit: 1 });
  assert.match(alerts.hits[0]?.snippet ?? "", /Telegram alert rang/);
  await h.write({ opId: randomUUID(), kind: "message.update", conversationId: CHAT_B, message: { ...rang, metadata: { hiddenFromTimeline: true } } } as HubOp);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.messagesPrinted === 4);
  // A note the User deleted is forgotten too.
  const lunch = (await h.ok<MemorySearchValue>({ action: "search", ...h.member, query: "lunch" })).notes[0];
  await h.ok({ action: "delete", noteId: lunch?.id });
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.notesPrinted === 2);

  // OpenAI stops taking the key: said in Settings, and the server goes back to words.
  h.ai.state.refuseAll = true;
  await h.ok({ action: "pick", ...h.member, text: "release again" });
  const stopped = await h.ok<SemanticSettingsView>({ action: "semantic-settings" });
  assert.match(stopped.keyError ?? "", /OpenAI refused the key/);
  assert.equal((await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text: "release" })).enabled, false);
  h.ai.state.refuseAll = false;
  assert.ok((await h.memory({ action: "semantic-key", key: GOOD_KEY })).ok);

  // OpenAI down: the same search by words, and no picks; for a while no
  // query waits on OpenAI again.
  h.ai.state.down = true;
  const fallback = await h.ok<MemorySearchValue>({ action: "search", ...h.member, query: "release workflow" });
  assert.equal(fallback.ranking, "any-word");
  assert.equal(fallback.notes[0]?.title, "Shipping the beta");
  const callsWhileDown = h.ai.state.calls;
  // Picks are off meanwhile (said so: the device gives the list instead),
  // and a session starting now gets the list, not the picks.
  assert.deepEqual(await h.ok<MemoryPickValue>({ action: "pick", ...h.member, text: "release" }), { enabled: false, notes: [] });
  const listWhileDown = await h.ok<MemoryIndexValue>({ action: "index", ...h.member, picks: true });
  assert.equal(listWhileDown.picks, undefined);
  assert.equal(listWhileDown.notes.length, 2);
  assert.equal(h.ai.state.calls, callsWhileDown);
  h.ai.state.down = false;

  // Removed: Settings shows no key.
  assert.deepEqual(await h.ok<SemanticSettingsView>({ action: "semantic-key", remove: true }), { keySet: false });
  assert.deepEqual([...h.ai.state.keys].sort(), [GOOD_KEY, REFUSED_KEY].sort());
});

test("a server restarted with the key reads the prints it kept and prints only what is new", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-semantic-restart-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const owner = createDeviceIdentity(new Date().toISOString());
  await storage.hub().setOwner({ deviceId: owner.originId, publicKeyDerBase64: owner.publicKeyDerBase64, name: "Mac", addedAt: new Date().toISOString() });
  const ai = openAi();
  const start = async () => {
    const composed = composeHub({ storage, hubId: "hub-semantic-restart", version: "test", keys: vapid(), log: () => undefined, fetchImpl: ai.fetchImpl });
    const http = await composed.server.listenHttp(0, "127.0.0.1");
    return { composed, base: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
  };
  const ask = async (base: string, request: Record<string, unknown>) => {
    const text = JSON.stringify(request);
    const response = await fetch(`${base}/v3/memory`, { method: "POST", body: text,
      headers: { "content-type": "application/json", authorization: signHubRequest(owner, { method: "POST", pathWithQuery: "/v3/memory", body: text }) } });
    return (await response.json() as MemoryResult<SemanticSettingsView>);
  };
  const first = await start();
  const write = async (base: string, ops: HubOp[]) => {
    const text = JSON.stringify({ ops });
    await fetch(`${base}/v3/ops`, { method: "POST", body: text,
      headers: { "content-type": "application/json", authorization: signHubRequest(owner, { method: "POST", pathWithQuery: "/v3/ops", body: text }) } });
  };
  await write(first.base, [{ opId: randomUUID(), kind: "conversation.create", conversationId: CHAT_A,
    conversation: { title: "Plans", kind: "chat", repoPath: "/work/accord", createdAt: new Date().toISOString(), metadata: { participants: [taylor] } } } as HubOp]);
  const message = (content: string): HubOp => {
    const id = randomUUID();
    return { opId: id, kind: "message.create", conversationId: CHAT_A, message: { id, role: "user", content, createdAt: new Date().toISOString(), status: "done" } } as HubOp;
  };
  await write(first.base, [message("Deploy the beta."), message("Lunch at noon.")]);
  assert.ok((await ask(first.base, { action: "semantic-key", key: GOOD_KEY })).ok);
  await until(async () => (await ask(first.base, { action: "semantic-settings" })), (value) => value.ok && value.value.catchingUp === false && value.value.messagesPrinted === 2);
  await first.composed.close();
  const inputsBefore = ai.state.inputs;

  const second = await start();
  t.after(() => second.composed.close());
  await write(second.base, [message("The phone alert rang.")]);
  const after = await until(async () => (await ask(second.base, { action: "semantic-settings" })), (value) => value.ok && value.value.catchingUp === false && value.value.messagesPrinted === 3);
  assert.ok(after.ok);
  // Only the new message was sent to OpenAI again.
  assert.equal(ai.state.inputs - inputsBefore, 1);
});

test("by meaning and by words take turns: a word only one note holds is not buried under notes close in meaning", async (t) => {
  const h = await hub(t);
  for (let index = 0; index < 6; index += 1) {
    await h.ok({ action: "write", ...h.member, requestId: randomUUID(), kind: "runbook", scope: "project", title: `Release step ${index}`, body: `Deploy part ${index} of the beta.`, tags: [] });
  }
  await h.ok({ action: "write", ...h.member, requestId: randomUUID(), kind: "article", scope: "project", title: "Lunch places", body: "The canteen's booking code is ZX42.", tags: [] });
  assert.ok((await h.memory({ action: "semantic-key", key: GOOD_KEY })).ok);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.catchingUp === false && value.notesPrinted === 7);
  const found = await h.ok<MemorySearchValue>({ action: "search", ...h.member, query: "релиз ZX42", limit: 3 });
  assert.equal(found.ranking, "meaning");
  assert.equal(found.notes.length, 3);
  assert.match(found.notes[0]?.title ?? "", /^Release step/);
  assert.equal(found.notes[1]?.title, "Lunch places");
  assert.match(found.notes[1]?.snippet ?? "", /ZX42/);
});

test("a key given again while old notes and messages are still being printed finishes printing them", async (t) => {
  const h = await hub(t);
  for (let index = 0; index < 120; index += 1) await h.say(CHAT_A, `Message ${index} about the beta release.`);
  // More than one request's worth: the first key's pass pauses between
  // requests, and is still going when the key is given again.
  assert.ok((await h.memory({ action: "semantic-key", key: GOOD_KEY })).ok);
  assert.ok((await h.memory({ action: "semantic-key", remove: true })).ok);
  assert.ok((await h.memory({ action: "semantic-key", key: GOOD_KEY })).ok);
  const view = await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.catchingUp === false, 40_000);
  assert.equal(view.messagesPrinted, 120);
});

test("before: chats and notes as they stood at a moment, by words and by meaning, the best of them before the cut to limit", async (t) => {
  const h = await hub(t);
  const CHAT_N = "chat-no-project";
  await h.write({ opId: randomUUID(), kind: "conversation.create", conversationId: CHAT_N,
    conversation: { title: "No project", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [taylor] } } } as HubOp);
  // One old message, less close and with fewer of the words asked than the newer ones.
  const old = await h.say(CHAT_B, "Beta deploy checklist, the long version: phones, alerts, the canteen and the rest.", "user", "2026-11-01T10:00:00.000Z");
  for (const day of ["02", "03", "04"]) await h.say(CHAT_B, `Beta deploy ${day}.`, "participant", `2026-12-${day}T10:00:00.000Z`);
  await h.say(CHAT_C, "Beta deploy of the other project.", "user", "2026-10-01T10:00:00.000Z");
  const noProjectOld = await h.say(CHAT_N, "Beta deploy without a project.", "user", "2026-11-01T10:00:00.000Z");
  await h.say(CHAT_N, "Beta deploy without a project, later.", "user", "2026-12-05T10:00:00.000Z");
  // A reply whose turn ran from 10:00 to 11:00: still being written before 11:00.
  const writing: ChatMessage = { id: randomUUID(), role: "participant", participantId: taylor.id, participantLabel: "taylor", content: "Lunch at noon, then the walk.",
    createdAt: "2026-11-20T10:00:00.000Z", status: "done", metadata: { runId: "r1", workedMs: 3_600_000 } };
  await h.write({ opId: writing.id, kind: "message.create", conversationId: CHAT_B, message: writing } as HubOp);
  const search = (query: string, extra: Record<string, unknown> = {}, member = h.member) => h.ok<ChatSearchValue>({ action: "chat-search", ...member, query, ...extra });
  const ids = (value: ChatSearchValue) => value.hits.map((hit) => hit.messageId);
  const writtenBy = async (query: string) => [ids(await search(query, { before: "2026-11-20T11:00:00.000Z" })), ids(await search(query, { before: "2026-11-20T11:00:00.001Z" }))];
  assert.deepEqual(await writtenBy("lunch"), [[], [writing.id]]);

  // By words: the best before the moment, not the best overall cut to `limit` first.
  assert.notEqual(ids(await search("beta deploy", { limit: 1 }))[0], old.id);
  const byWords = await search("beta deploy", { limit: 1, before: "2026-11-15T00:00:00Z" });
  assert.deepEqual([ids(byWords), byWords.ranking, byWords.before, byWords.hits[0]?.createdAt], [[old.id], "any-word", "2026-11-15T00:00:00.000Z", old.createdAt]);
  // Strictly before, in any zone: 12:00+02:00 is 10:00 UTC, the time of the newer ones.
  assert.deepEqual(ids(await search("beta deploy", { before: "2026-12-02T12:00:00+02:00" })), [old.id]);
  assert.equal((await search("beta deploy", { before: "2026-12-02T10:00:00.001Z" })).hits.length, 2);
  // A bound that leaves nothing finds nothing, and says it searched by date.
  assert.deepEqual(await search("beta deploy", { before: "2026-01-01" }), { hits: [], ranking: "any-word", before: "2026-01-01T00:00:00.000Z", beforeSettled: true });
  // A chat with no project searches the chats with no project, bounded the same way.
  assert.deepEqual(ids(await search("beta deploy", { before: "2026-12-01" }, { conversationId: CHAT_N, participantId: taylor.id })), [noProjectOld.id]);
  // Without it, as before; a moment without its zone, or a day that does not exist, is refused.
  assert.equal((await search("beta deploy")).before, undefined);
  for (const before of ["2026-12-01T10:00", "2026-02-30", "yesterday", 1764583200000, null]) {
    const refused = await h.memory({ action: "chat-search", ...h.member, query: "beta", before });
    assert.ok(!refused.ok && refused.error.code === "invalid_request" && /ISO 8601 with its time zone/.test(refused.error.message), JSON.stringify(refused));
  }

  // Notes: only those last changed strictly before the moment.
  const note = (title: string, body: string) => h.ok<MemoryNote>({ action: "write", ...h.member, requestId: randomUUID(), kind: "runbook", scope: "project", title, body, tags: [] });
  const earlier = await note("Shipping the beta", "Run the Release workflow on GitHub.");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const moment = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await note("Beta rollout steps", "Deploy the beta and watch the release feed.");
  const titles = async (query: string, extra: Record<string, unknown> = {}) => {
    const found = await h.ok<MemorySearchValue>({ action: "search", ...h.member, query, ...extra });
    return { titles: found.notes.map((item) => item.title).sort(), ranking: found.ranking, before: found.before };
  };
  assert.deepEqual(await titles("beta release", { before: moment, limit: 1 }), { titles: ["Shipping the beta"], ranking: "any-word", before: moment });
  assert.deepEqual((await titles("beta release")).titles, ["Beta rollout steps", "Shipping the beta"]);
  assert.deepEqual((await titles("beta release", { before: "2026-01-01" })).titles, []);
  const noWords = await h.ok<MemorySearchValue>({ action: "search", ...h.member, before: moment });
  assert.deepEqual(noWords.notes.map((item) => item.title), ["Shipping the beta"]);
  const refusedNote = await h.memory({ action: "search", ...h.member, query: "beta", before: "2026-12-01T10:00" });
  assert.ok(!refusedNote.ok && refusedNote.error.code === "invalid_request");

  // By meaning: the same bounds, applied before ranking.
  assert.ok((await h.memory({ action: "semantic-key", key: GOOD_KEY })).ok);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.catchingUp === false && value.notesPrinted === 2 && value.messagesPrinted === 8);
  assert.notEqual(ids(await search("выкатка", { limit: 1 }))[0], old.id);
  const byMeaning = await search("выкатка", { limit: 1, before: "2026-11-15T00:00:00Z" });
  assert.deepEqual([ids(byMeaning), byMeaning.ranking, byMeaning.before], [[old.id], "meaning", "2026-11-15T00:00:00.000Z"]);
  assert.deepEqual(await writtenBy("обед"), [[], [writing.id]]);
  assert.deepEqual(await search("выкатка", { before: "2026-01-01" }), { hits: [], ranking: "any-word", before: "2026-01-01T00:00:00.000Z", beforeSettled: true });
  assert.deepEqual(ids(await search("выкатка", { before: "2026-12-01" }, { conversationId: CHAT_N, participantId: taylor.id })), [noProjectOld.id]);
  assert.deepEqual(await titles("выкатка", { before: moment }), { titles: ["Shipping the beta"], ranking: "meaning", before: moment });
  // A note changed after the moment may hold what was learned since: left out.
  await h.ok({ action: "write", ...h.member, requestId: randomUUID(), noteId: earlier.id, baseVersion: earlier.version, body: "Run the Release workflow, then check the feed." });
  assert.deepEqual((await titles("выкатка", { before: moment })).titles, []);
  assert.deepEqual((await titles("beta release", { before: moment })).titles, []);
  // A note archived since was live then (archiving changes no text); only one archived before the moment is in its archive.
  const kept = await note("Zebra checklist", "Check the zebra crossing before the release.");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const liveThen = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await h.ok({ action: "archive", ...h.member, requestId: randomUUID(), noteId: kept.id });
  const later = new Date(Date.now() + 60_000).toISOString();
  const has = async (extra: Record<string, unknown>) => (await titles("zebra", extra)).titles.includes("Zebra checklist");
  assert.deepEqual([await has({ before: liveThen }), await has({ before: liveThen, archived: true }), await has({}), await has({ archived: true }),
    await has({ before: later }), await has({ before: later, archived: true })], [true, false, false, true, false, true]);
});

test("project: any member searches another project's chats and notes, or those with no project, by words and by meaning, and opens a note found there", async (t) => {
  const h = await hub(t);
  const CHAT_N = "chat-no-project";
  await h.write({ opId: randomUUID(), kind: "conversation.create", conversationId: CHAT_N,
    conversation: { title: "No project", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [taylor] } } } as HubOp);
  await h.say(CHAT_A, "Beta deploy from the plans chat.");
  const otherOld = await h.say(CHAT_C, "Beta deploy of the other project, the first time.", "user", "2026-11-01T10:00:00.000Z");
  const otherNew = await h.say(CHAT_C, "Beta deploy of the other project, again.", "user", "2026-12-02T10:00:00.000Z");
  const loose = await h.say(CHAT_N, "Beta deploy without a project.");
  const search = (query: string, extra: Record<string, unknown>) => h.ok<ChatSearchValue>({ action: "chat-search", ...h.member, query, ...extra });
  const ids = (value: ChatSearchValue) => value.hits.map((hit) => hit.messageId).sort();

  // By its folder's name (any case) or its path; the echo says which was searched.
  const other = await search("beta deploy", { project: "OTHER" });
  assert.deepEqual([ids(other), other.project, other.hits.every((hit) => hit.chatTitle === "Other project" && !hit.thisChat)], [[otherNew.id, otherOld.id].sort(), "/work/other", true]);
  assert.deepEqual(ids(await search("beta deploy", { project: "/work/other", before: "2026-11-15" })), [otherOld.id]);
  // "" names the chats with no project; the member's own project is searched as before without it.
  const none = await search("beta deploy", { project: "" });
  assert.deepEqual([ids(none), none.project], [[loose.id], ""]);
  const own = await search("beta deploy", {});
  assert.deepEqual([own.hits.map((hit) => hit.chatTitle), own.project], [["Plans"], undefined]);
  // A project she does not have (no chat in such a folder) is refused with the list of hers, never an empty answer.
  for (const project of ["nope", "/work/gone", 7]) {
    const refused = await h.memory({ action: "chat-search", ...h.member, query: "beta", project });
    assert.ok(!refused.ok && refused.error.code === "invalid_request", JSON.stringify(refused));
    if (typeof project === "string") assert.match(refused.error.message, /Her projects: accord \(\/work\/accord\), other \(\/work\/other\)/);
  }

  // Notes: that project's and the global ones, not the asking chat's own places.
  const write = (conversationId: string, title: string, scope: string) => h.ok<MemoryNote>({ action: "write", conversationId, participantId: taylor.id,
    requestId: randomUUID(), kind: "article", scope, title, body: `${title}: how the beta release goes.`, tags: [] });
  const otherNote = await write(CHAT_C, "Other project release", "project");
  const otherChatNote = await write(CHAT_C, "Other chat's own release note", "chat");
  await write(CHAT_A, "Accord release", "project");
  await write(CHAT_A, "Plans chat release", "chat");
  await write(CHAT_A, "Release everywhere", "global");
  const titles = async (extra: Record<string, unknown>) => {
    const found = await h.ok<MemorySearchValue>({ action: "search", ...h.member, query: "beta release", ...extra });
    return [found.notes.map((note) => note.title).sort(), found.project];
  };
  assert.deepEqual(await titles({ project: "other" }), [["Other project release", "Release everywhere"], "/work/other"]);
  assert.deepEqual(await titles({ project: "" }), [["Release everywhere"], ""]);
  assert.deepEqual(await titles({}), [["Accord release", "Plans chat release", "Release everywhere"], undefined]);
  const refusedNotes = await h.memory({ action: "search", ...h.member, query: "beta", project: "nope" });
  assert.ok(!refusedNotes.ok && /Her projects/.test(refusedNotes.error.message));
  // A note found in another project opens; another chat's own note stays closed.
  assert.equal((await h.ok<MemoryNote>({ action: "read", ...h.member, noteId: otherNote.id })).title, "Other project release");
  const closed = await h.memory({ action: "read", ...h.member, noteId: otherChatNote.id });
  assert.ok(!closed.ok && closed.error.code === "not_found");

  // By meaning too.
  assert.ok((await h.memory({ action: "semantic-key", key: GOOD_KEY })).ok);
  await until(() => h.ok<SemanticSettingsView>({ action: "semantic-settings" }), (value) => value.catchingUp === false && value.notesPrinted === 5 && value.messagesPrinted === 4);
  const byMeaning = await search("выкатка", { project: "other", before: "2026-11-15" });
  assert.deepEqual([ids(byMeaning), byMeaning.ranking, byMeaning.project], [[otherOld.id], "meaning", "/work/other"]);
  assert.deepEqual(ids(await search("выкатка", { project: "" })), [loose.id]);
  const notesByMeaning = await h.ok<MemorySearchValue>({ action: "search", ...h.member, query: "выкатка", project: "other" });
  assert.deepEqual([notesByMeaning.notes.map((note) => note.title).sort(), notesByMeaning.ranking], [["Other project release", "Release everywhere"], "meaning"]);
});
