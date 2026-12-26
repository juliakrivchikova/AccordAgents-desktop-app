import assert from "node:assert/strict";
import test from "node:test";
import { scriptDependencies } from "../test/scriptParts";
import { approvedScript, finishedRuns, harness, waitFor } from "../test/scriptHarness";
import { heldGroups } from "./heldMessages";

const THREE_POSTS = `
  for (const n of [1, 2, 3]) {
    const r = await fetch(process.env.ACCORD_API_URL + "/messages", { method: "POST", headers: { Authorization: "Bearer " + process.env.ACCORD_SCRIPT_TOKEN }, body: JSON.stringify({ chatId: "chat-1", text: "@taylor " + n, mentions: ["@taylor"] }) });
    console.log((await r.json()).status);
  }
`;

test("messages over the hourly limit wait for nobody: they go out by themselves, together and in order, as soon as it allows", async (t) => {
  let now = Date.parse("2026-12-26T09:00:00.000Z");
  const h = await harness(t, { now: () => now });
  const request = await approvedScript(h, { maxWakeupsPerHour: 1, schedule: { kind: "cron", expression: "0 9 * * *", timeZone: "UTC" }, files: [{ path: "watch.mjs", content: THREE_POSTS }] }, {});
  await h.service.runNow(request.scriptId);
  const runs = await finishedRuns(h, request.scriptId);
  assert.match(runs[0]!.outputTail ?? "", /posted\nheld\nheld/);
  assert.equal(h.posted.length, 1, "nobody is asked to release anything");
  const waiting = await h.service.summary(request.scriptId);
  assert.equal(waiting.heldMessageCount, 2);
  assert.equal(waiting.health, "holding-messages");
  now += 59 * 60_000;
  await h.service.tick();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(h.posted.length, 1, "the limit still holds them");
  now += 60_000;
  await h.service.tick();
  await waitFor(async () => h.posted.length === 2 || undefined);
  assert.equal(h.posted[1]!.content, [
    "2 messages waited for the task's hourly limit; here they are together, oldest first.",
    "[26 Dec 2026, 09:00]\n@taylor 2", "[26 Dec 2026, 09:00]\n@taylor 3"
  ].join("\n\n"));
  assert.deepEqual(h.posted[1]!.participantIds, ["p-taylor"]);
  await waitFor(async () => (await h.service.summary(request.scriptId)).heldMessageCount === 0 || undefined);
  // Together they were one wake-up: the next hour starts from it.
  await h.service.runNow(request.scriptId);
  await finishedRuns(h, request.scriptId, 2);
  assert.equal((await h.service.summary(request.scriptId)).heldMessageCount, 3);
});

test("a new message never overtakes the ones that wait: when the limit allows one more, it goes out with them", async (t) => {
  let now = Date.parse("2026-12-26T09:00:00.000Z");
  const h = await harness(t, { now: () => now });
  const request = await approvedScript(h, { maxWakeupsPerHour: 1, files: [{ path: "watch.mjs", content: THREE_POSTS }] }, {});
  await h.service.runNow(request.scriptId);
  await finishedRuns(h, request.scriptId);
  now += 60 * 60_000;
  await h.service.runNow(request.scriptId);
  const runs = await finishedRuns(h, request.scriptId, 2);
  assert.match(runs[0]!.outputTail ?? "", /posted\nheld\nheld/, "the script hears that its message went out");
  assert.equal(h.posted.length, 2);
  assert.match(h.posted[1]!.content, /^3 messages waited[\s\S]*@taylor 2[\s\S]*@taylor 3[\s\S]*@taylor 1$/);
});

test("messages for other members, or for nobody, never wait behind the ones the wake-up limit holds", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h, { maxWakeupsPerHour: 1, files: [{ path: "watch.mjs", content: THREE_POSTS.replace('mentions: ["@taylor"]', 'mentions: n === 3 ? [] : ["@taylor"]') }] }, {});
  await h.service.runNow(request.scriptId);
  const runs = await finishedRuns(h, request.scriptId);
  assert.match(runs[0]!.outputTail ?? "", /posted\nheld\nposted/);
});

test("what waits is put together per chat and members; only what no turn could read goes in a second message", () => {
  const row = (id: string, participantIds: string[], text: string) => ({ id, chatId: "c", participantIds, text, createdAt: "2026-12-26T09:00:00.000Z" });
  assert.deepEqual(heldGroups([row("1", ["a", "b"], "x"), row("2", ["a"], "y"), row("3", ["b", "a"], "z")]).map((group) => group.items.map((item) => item.id)), [["1", "3"], ["2"]]);
  const long = "x".repeat(60_000);
  assert.deepEqual(heldGroups([row("1", ["a"], long), row("2", ["a"], long), row("3", ["a"], "z")]).map((group) => group.items.map((item) => item.id)), [["1"], ["2", "3"]], "in order all the same");
});

test("waiting messages that cannot be posted are tried again, say why, and are dropped after a day with a word in the chat", async (t) => {
  let now = Date.parse("2026-12-26T09:00:00.000Z");
  const h = await harness(t, { now: () => now });
  const request = await approvedScript(h, { maxWakeupsPerHour: 1, schedule: { kind: "cron", expression: "0 9 1 1 *", timeZone: "UTC" }, files: [{ path: "watch.mjs", content: THREE_POSTS }] }, {});
  await h.service.runNow(request.scriptId);
  await finishedRuns(h, request.scriptId);
  const gateway = scriptDependencies(h.service).options.chat;
  const original = gateway.postScriptMessage;
  let tries = 0;
  gateway.postScriptMessage = async () => { tries += 1; throw new Error("That chat is archived."); };
  now += 60 * 60_000;
  await h.service.tick();
  await waitFor(async () => (await h.service.summary(request.scriptId)).lastError?.includes("That chat is archived.") || undefined);
  await h.service.tick();
  assert.equal(tries, 1, "not at every pass");
  gateway.postScriptMessage = original;
  await h.service.setEnabled(request.scriptId, false);
  now += 24 * 60 * 60_000;
  await h.service.tick();
  assert.equal((await h.service.summary(request.scriptId)).heldMessageCount, 2, "a task that is off sends nothing");
  await h.service.setEnabled(request.scriptId, true);
  await h.service.tick();
  await waitFor(async () => h.posted.some((item) => /Dropped 2 messages that waited longer than a day because posting failed: That chat is archived\./.test(item.content)) || undefined);
  assert.equal((await h.service.summary(request.scriptId)).heldMessageCount, 0);
});

test("releasing held messages keeps the ones that could not be posted", async (t) => {
  const h = await harness(t);
  const request = await approvedScript(h, {
    maxWakeupsPerHour: 1,
    files: [{ path: "w.mjs", content: `
      for (const n of [1, 2, 3]) {
        await fetch(process.env.ACCORD_API_URL + "/messages", { method: "POST", headers: { Authorization: "Bearer " + process.env.ACCORD_SCRIPT_TOKEN }, body: JSON.stringify({ chatId: "chat-1", text: "@taylor " + n, mentions: ["@taylor"] }) });
      }
    ` }]
  }, {});
  await h.service.runNow(request.scriptId);
  await finishedRuns(h, request.scriptId);
  assert.equal((await h.service.summary(request.scriptId)).heldMessageCount, 2);
  // The User's Send now: whatever the limit, all of them together.
  const original = scriptDependencies(h.service).options.chat.postScriptMessage;
  scriptDependencies(h.service).options.chat.postScriptMessage = async () => {
    throw new Error("A member the script mentions is no longer in this chat.");
  };
  await assert.rejects(h.service.releaseHeld(request.scriptId), /no longer in this chat/);
  assert.equal((await h.service.summary(request.scriptId)).heldMessageCount, 2, "nothing is lost");
  scriptDependencies(h.service).options.chat.postScriptMessage = original;
  await h.service.releaseHeld(request.scriptId);
  assert.equal((await h.service.summary(request.scriptId)).heldMessageCount, 0);
  assert.equal(h.posted.length, 2, "in one message");
});
