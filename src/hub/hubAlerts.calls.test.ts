import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "../main/services/storage";
import type { UrgentAlertPhoneTest, UrgentAlertSettingsView, UrgentAlertView } from "../shared/urgentAlerts";
import { spokenAlert } from "./alertChannels";
import { callTwiml } from "./hubAlerts";
import { connectPhone, connectTelegram, hub, raise, reaches, seedChat, settingsOf, stateOf, until, type Hub } from "./hubAlerts/test/alertsFixtures";
import { ACCOUNT_SID, AUTH_TOKEN, type StandInCall } from "./hubAlerts/test/twilioStandIn";

const PROMPT = "Press 1 to confirm. Press 2 to hear it again.";
const PHONE = { from: "+14155550134", to: "+35799000222" };
/** For calls that come up late and are not lost, on a busy machine too. */
const PATIENT = { callLostMs: 20_000 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server with a phone connected, and an alert raised on it. */
async function alerted(t: test.TestContext, plans: Hub["world"]["twilio"]["plans"] = [], options: Parameters<typeof hub>[1] = {}) {
  const h = await hub(t, options);
  await seedChat(h);
  await connectPhone(h);
  h.world.twilio.plans.push(...plans);
  const alertId = (await raise(h, h.owner)).value!.alertId;
  return { h, twilio: h.world.twilio, alertId };
}

const talking = (h: Hub, index = 0): Promise<StandInCall> =>
  until(() => h.world.calls[index]?.status === "in-progress" ? h.world.calls[index] : undefined, `call ${index + 1} to be answered`);

const tryPhone = (h: Hub, numbers: { from: string; to: string } = PHONE) =>
  h.alerts<{ testId: string; test: UrgentAlertPhoneTest }>(h.owner, { action: "phone.try", accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, ...numbers });

const testState = async (h: Hub, testId: string) =>
  (await h.alerts<{ test: UrgentAlertPhoneTest }>(h.owner, { action: "phone.try-status", testId })).value?.test;

const testEnds = (h: Hub, testId: string, ms?: number): Promise<UrgentAlertPhoneTest> =>
  until(async () => { const result = await testState(h, testId); return result?.state !== "calling" ? result : undefined; }, "the test call to end", ms);

async function temporaryDir(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-calls-"));
  // Runs before the servers of the test are closed: they may still write.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

test("with no reaction it calls three times, three minutes apart, then says nobody answered; Got it still ends it", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectTelegram(h);
  await connectPhone(h);
  const alertId = (await raise(h, h.owner)).value!.alertId;
  const view = await reaches(h, alertId, "unanswered", 8_000);
  assert.deepEqual(view.calls.map((call) => call.status), ["no-answer", "no-answer", "no-answer"]);
  assert.deepEqual(h.world.calls.map(({ from, to }) => ({ from, to })), [PHONE, PHONE, PHONE]);
  assert.equal(h.world.twilio.flows.length, 1, "one flow for every call");
  await until(() => h.world.edits.some((edit) => edit.text.includes("Called 3 times")), "Telegram to say nobody answered");
  const closed = await h.alerts<UrgentAlertView>(h.owner, { action: "close", alertId });
  assert.deepEqual([closed.value?.state, closed.value?.ackSource, Boolean(closed.value?.closedAt)], ["acknowledged", "app", true]);
  assert.equal(h.world.calls.length, 3, "no call after it");
});

test("1 on the call ends the alert; no other call follows", async (t) => {
  const { h, alertId } = await alerted(t, [{ keys: ["1"] }]);
  const done = await reaches(h, alertId, "acknowledged");
  assert.deepEqual([done.ackSource, done.callMode, done.calls[0].status], ["call", "keypad", "completed"]);
  const [call] = h.world.calls;
  assert.match(call.said[0], /^Urgent alert from taylor in the chat Deploy monitoring\. Production deploy failed/);
  assert.equal(call.said.at(-1), "Got it. Goodbye.");
  await pause(300);
  assert.equal(h.world.calls.length, 1);
});

test("answering without 1 (voicemail) is no Got it: it asks twice, then the server calls again; 2 repeats the alert", async (t) => {
  const { h, alertId } = await alerted(t, [{ keys: [] }, { keys: ["2", "", "1"] }]);
  const done = await reaches(h, alertId, "acknowledged");
  assert.deepEqual(done.calls.map((call) => call.status), ["completed", "completed"]);
  const [voicemail, second] = h.world.calls;
  assert.deepEqual(voicemail.said.slice(1), [PROMPT, PROMPT, "Goodbye."]);
  assert.deepEqual(second.said, [voicemail.said[0], voicemail.said[0], PROMPT, "Got it. Goodbye."]);
});

test("Got it elsewhere stops the call, still ringing or already talking", async (t) => {
  for (const answered of [false, true]) {
    const { h, twilio, alertId } = await alerted(t, [{ keys: [], hold: true }]);
    const call = answered ? await talking(h) : await until(() => h.world.calls[0], "the call to ring");
    const closed = await h.alerts<UrgentAlertView>(h.owner, { action: "close", alertId });
    assert.equal(closed.value?.calls[0].status, "canceled");
    await until(() => !twilio.live(), "Twilio to be told to end the call");
    await until(() => !twilio.runs[0].active, "its run to end");
    await pause(200);
    assert.equal(h.world.calls.length, 1, "no further call");
    assert.equal(call.said.includes("Got it. Goodbye."), false);
    await h.close();
  }
});

test("Got it while Twilio is still asked for the call stops what it places", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  h.world.twilio.plans.push({ keys: [], hold: true });
  h.world.twilio.faults.startDelayMs = 1_500;
  const alertId = (await raise(h, h.owner)).value!.alertId;
  await reaches(h, alertId, "calling");
  assert.equal(h.world.calls.length, 0);
  const asked = Date.now();
  assert.equal((await h.alerts<UrgentAlertView>(h.owner, { action: "close", alertId })).value?.state, "acknowledged");
  assert.ok(Date.now() - asked < 1_200, "Got it does not wait for Twilio");
  await until(() => h.world.calls[0], "the call Twilio placed all the same");
  await until(() => !h.world.twilio.live(), "it to be stopped");
});

test("Got it stops the call although Twilio fails some of the requests, or does not list the call yet", async (t) => {
  for (const [name, faults] of Object.entries({
    failing: { once: [/^GET .*\/Calls/, /^POST .*\/Executions\/FN/, /^POST .*\/Calls\/CA/] },
    "its start unanswered, not listed yet": { startUnanswered: true, runsUnlisted: 2 }
  })) {
    const h = await hub(t, PATIENT);
    await seedChat(h);
    await connectPhone(h);
    const { twilio } = h.world;
    twilio.plans.push({ keys: [], hold: true });
    if ("startUnanswered" in faults) Object.assign(twilio.faults, faults);
    const alertId = (await raise(h, h.owner)).value!.alertId;
    await until(() => h.world.calls[0], `the call to ring (${name})`);
    Object.assign(twilio.faults, faults, { startUnanswered: false });
    await h.alerts(h.owner, { action: "close", alertId });
    await until(() => !twilio.live() && !twilio.runs[0].active, `the call and its run to end (${name})`);
    await pause(200);
    assert.equal(h.world.calls.length, 1, name);
    await h.close();
  }
});

test("a slow start is not taken for a lost one: one call, and 1 on it counts", async (t) => {
  const h = await hub(t, { callLostMs: 2_000 });
  await seedChat(h);
  await connectPhone(h);
  // Longer than a lost call is waited for; its call is not listed at once.
  Object.assign(h.world.twilio.faults, { startDelayMs: 2_500, callsUnlisted: 2 });
  h.world.twilio.plans.push({ keys: ["1"] });
  const alertId = (await raise(h, h.owner)).value!.alertId;
  await reaches(h, alertId, "acknowledged", 15_000);
  assert.equal(h.world.calls.length, 1);
});

test("the phone changed while it rings: that call is followed and stopped where it rings, the next one goes to the new phone", async (t) => {
  for (const pressed of [true, false]) {
    const h = await hub(t, PATIENT);
    await seedChat(h);
    await connectPhone(h);
    const { twilio } = h.world;
    twilio.faults.callsUnlisted = 2;
    twilio.plans.push({ keys: [], hold: true }, { keys: ["1"] });
    const alertId = (await raise(h, h.owner)).value!.alertId;
    await until(() => h.world.calls[0], "the call to ring");
    await h.alerts(h.owner, { action: "phone.save", from: PHONE.from, to: "+35799000111" });
    const call = await talking(h);
    if (pressed) twilio.press(call, "1");
    else twilio.hangUp(call);
    await reaches(h, alertId, "acknowledged");
    assert.deepEqual(h.world.calls.map(({ to }) => to), pressed ? [PHONE.to] : [PHONE.to, "+35799000111"]);
    await h.close();
  }
});

test("another alert does not wait for a call Twilio says nothing about", async (t) => {
  for (const placedAgain of [false, true]) {
    const h = await hub(t);
    await seedChat(h);
    await connectPhone(h);
    const { twilio } = h.world;
    twilio.plans.push({ keys: [], hold: true }, { keys: ["1"] });
    twilio.faults.startLost = placedAgain;
    const alertId = (await raise(h, h.owner)).value!.alertId;
    await (placedAgain ? until(() => !twilio.faults.startLost, "the first start to be lost") : talking(h));
    // The second alert comes due while the lost call is being placed again.
    Object.assign(twilio.faults, { callReads: 1_000, startDelayMs: placedAgain ? 1_500 : 0 });
    const second = (await raise(h, h.owner, "Second alert")).value!.alertId;
    await until(() => h.world.calls[1], `the second alert's call (placed again: ${placedAgain})`, 10_000);
    assert.equal((await stateOf(h, alertId))?.state, "calling", "the first is still looked for");
    twilio.faults.callReads = 0;
    await reaches(h, second, "acknowledged");
    await h.close();
  }
});

test("a test call does not keep the dialog waiting for a slow Twilio, and its result still comes", async (t) => {
  const h = await hub(t, { testPlacedMs: 50 });
  h.world.twilio.faults.startDelayMs = 400;
  h.world.twilio.plans.push({ keys: ["1"] });
  const tried = await tryPhone(h);
  assert.equal(tried.value?.test.state, "calling");
  assert.equal(h.world.calls.length, 0, "answered before Twilio did");
  assert.equal((await tryPhone(h)).ok, false, "one at a time all the same");
  assert.equal((await testEnds(h, tried.value!.testId)).state, "pressed");
});

test("a call Twilio placed without answering is found again: 1 on it counts, and it is not placed twice", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  const { twilio } = h.world;
  // No answer at all, and one that breaks off.
  for (const [index, fault] of [{ startUnanswered: true }, { startCutOff: true }].entries()) {
    Object.assign(twilio.faults, fault);
    twilio.plans.push({ keys: ["1"] });
    const alertId = (await raise(h, h.owner, `Alert ${index}`)).value!.alertId;
    await reaches(h, alertId, "acknowledged");
    assert.equal(h.world.calls.length, index + 1);
  }

  // The same for a test call.
  twilio.faults.startUnanswered = true;
  twilio.plans.push({ keys: ["1"] });
  assert.equal((await testEnds(h, (await tryPhone(h)).value!.testId)).state, "pressed");
});

test("a moment's trouble in Studio or the database does not cost the call its 1", async (t) => {
  for (const trouble of ["studio", "database"]) {
    const h = await hub(t);
    await seedChat(h);
    await connectPhone(h);
    const { twilio } = h.world;
    twilio.plans.push({ keys: [], hold: true });
    let failed = 0;
    if (trouble === "studio") twilio.faults.once.push(/^GET .*Flows$/, /^GET .*Flows$/);
    else {
      const sql = h.storage.sqlExecutor();
      // The first time the placed call is written down.
      h.storage.sqlExecutor = () => ({ ...sql, runSql: async (query) => {
        if (/^update urgent_alerts .*"run":/s.test(query) && !failed) {
          failed += 1;
          throw new Error("SQLite operation timed out.");
        }
        return sql.runSql(query);
      } });
    }
    const alertId = (await raise(h, h.owner)).value!.alertId;
    twilio.press(await talking(h), "1");
    await reaches(h, alertId, "acknowledged");
    assert.deepEqual([h.world.calls.length, failed], [1, trouble === "database" ? 1 : 0], trouble);
    await h.close();
  }
});

test("the goodbye after 1 is said to its end before another alert's call", async (t) => {
  const { h, twilio, alertId } = await alerted(t, [{ keys: [], hold: true }, { keys: ["1"] }]);
  const first = await talking(h);
  const second = (await raise(h, h.owner, "Second alert")).value!.alertId;
  await pause(300);
  twilio.faults.lastWords = 6;
  twilio.press(first, "1");
  await reaches(h, alertId, "acknowledged");
  await reaches(h, second, "acknowledged");
  assert.deepEqual(h.world.calls.map((call) => Boolean(call.cut)), [false, false]);
});

test("a start Twilio lost is made again, in the same call of the three", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  h.world.twilio.faults.startLost = true;
  h.world.twilio.plans.push({ keys: ["1"] });
  const alertId = (await raise(h, h.owner)).value!.alertId;
  const done = await reaches(h, alertId, "acknowledged");
  assert.equal(done.calls.length, 1);
  assert.equal(h.world.twilio.runs.length, 1);
});

test("without Studio the phone still rings and the alert is read out; answering it is no Got it", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  h.world.twilio.faults.studioRefuses = true;
  h.world.twilio.plans.push({ keys: [] });
  const alertId = (await raise(h, h.owner)).value!.alertId;
  await until(() => h.world.calls[1], "the call after the answered one");
  assert.match(h.world.calls[0].said.join(" "), /Production deploy failed.*Keys are not heard on this call\. Confirm in the app\./);
  assert.notEqual((await stateOf(h, alertId))?.state, "acknowledged");
  await h.alerts(h.owner, { action: "close", alertId });
  await until(() => !h.world.twilio.live(), "the call to stop");

  h.world.twilio.plans.splice(0, h.world.twilio.plans.length, { keys: [] });
  const tried = await until(async () => (await tryPhone(h)).value, "the line to be free");
  const tested = await testEnds(h, tried.testId);
  assert.deepEqual([tested.state, tested.error], ["failed", "The phone was called, but Twilio Studio didn't take the call, so 1 on it can't be heard."]);
});

test("a call Twilio does not allow says why, on the card and on a test call", async (t) => {
  const why = "Account not authorized to call +35799000222.";
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  Object.assign(h.world.twilio.faults, { runPlacesNoCall: true, callsRefused: why });
  const alertId = (await raise(h, h.owner)).value!.alertId;
  const view = await reaches(h, alertId, "unanswered", 8_000);
  assert.deepEqual(view.calls.map((call) => [call.status, call.error]), Array(3).fill(["failed", `Twilio: ${why}`]));
  const tested = await testEnds(h, (await tryPhone(h)).value!.testId);
  assert.deepEqual([tested.state, tested.error, tested.lost], ["failed", `Twilio: ${why}`, undefined]);
  assert.equal((await settingsOf(h))?.phone?.error, undefined, "the keys are good");
});

test("two alerts ring one after the other, and a test call waits its turn", async (t) => {
  const { h, twilio, alertId } = await alerted(t, [{ keys: [], hold: true }, { keys: ["1"] }]);
  const second = (await raise(h, h.owner, "Second alert")).value!.alertId;
  const first = await talking(h);
  const refused = await tryPhone(h);
  assert.deepEqual([refused.ok, refused.error?.message], [false, "A call is still ringing. Wait for it to end."]);
  await pause(300);
  assert.equal(h.world.calls.length, 1, "the second waits for the first to end");
  const [ringing, waiting] = first.said[0].includes("Second alert") ? [second, alertId] : [alertId, second];
  assert.equal((await stateOf(h, waiting))?.calls.length, 0);
  twilio.press(first, "1");
  await reaches(h, ringing, "acknowledged");
  await reaches(h, waiting, "acknowledged");
  assert.equal(h.world.calls.length, 2);
});

test("an alert due during a test call is called once that one ends", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  h.world.twilio.plans.push({ keys: [], hold: true }, { keys: ["1"] });
  const tried = await tryPhone(h);
  const call = await talking(h);
  const alertId = (await raise(h, h.owner)).value!.alertId;
  await pause(400);
  assert.equal(h.world.calls.length, 1);
  h.world.twilio.press(call, "1");
  assert.equal((await testEnds(h, tried.value!.testId)).state, "pressed");
  await reaches(h, alertId, "acknowledged");
});

test("a run left over in Twilio does not hold back the next call", async (t) => {
  const { h, twilio, alertId } = await alerted(t, [{ keys: [], hold: true }]);
  await talking(h);
  // The server forgets it (its copy of the settings and alerts was lost).
  await h.storage.sqlExecutor().runSql(`delete from urgent_alerts where id = '${alertId}';`);
  twilio.plans.push({ keys: ["1"] });
  const next = (await raise(h, h.owner, "After it")).value!.alertId;
  await reaches(h, next, "acknowledged");
  assert.deepEqual(h.world.calls.map((call) => call.status), ["completed", "completed"]);
  assert.equal(h.world.calls.length, 2);
});

test("a server stopped in the middle of a call follows it when it starts again, and uses the same flow", async (t) => {
  const dir = await temporaryDir(t);
  const first = await alerted(t, [{ keys: [], hold: true }], { dir });
  const call = await talking(first.h);
  await first.h.close();
  first.twilio.press(call, "1");
  const second = await hub(t, { dir, owner: first.h.owner, twilio: first.twilio });
  await reaches(second, first.alertId, "acknowledged");
  assert.equal(first.twilio.calls.length, 1);

  // Deleted in the Twilio Console: made again, once.
  first.twilio.plans.push({ keys: ["1"] }, { keys: ["1"] });
  await reaches(second, (await raise(second, second.owner, "Next")).value!.alertId, "acknowledged");
  assert.equal(first.twilio.flows.length, 1, "found, not made a second time");
  first.twilio.flows.splice(0);
  await reaches(second, (await raise(second, second.owner, "Next again")).value!.alertId, "acknowledged");
  assert.equal(first.twilio.flows.length, 1);
});

test("a call due while the server was down is placed after it starts again", async (t) => {
  const dir = await temporaryDir(t);
  const { h, alertId } = await alerted(t, [], { dir });
  await h.close();
  assert.equal(h.world.calls.length, 0);
  const second = await hub(t, { dir, owner: h.owner });
  await until(() => second.world.calls[0], "the call after the restart");
  const view = await until(async () => { const current = await stateOf(second, alertId); return current?.calls.length ? current : undefined; }, "the card to show the call");
  assert.equal(view.calls[0].attempt, 1);
});

test("a call placed by an older server is followed to its end, then the server calls again", async (t) => {
  const dir = await temporaryDir(t);
  const { h, alertId } = await alerted(t, [{ keys: [], hold: true }], { dir });
  const call = await talking(h);
  await h.close();
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  await storage.sqlExecutor().runSql(`update urgent_alerts set record_json = json_set(json_remove(record_json, '$.call'), '$.callSid', '${call.sid}', '$.view.callMode', 'answer') where id = '${alertId}';`);
  h.world.twilio.plans.push({ keys: ["1"] });
  const second = await hub(t, { dir, owner: h.owner, twilio: h.world.twilio });
  await pause(100);
  h.world.twilio.hangUp(call);
  const done = await reaches(second, alertId, "acknowledged");
  assert.deepEqual([done.calls.length, done.callMode], [2, "keypad"]);
});

test("a phone disconnected while it rings, or is only being called, stops ringing; no further call is placed", async (t) => {
  for (const placing of [false, true]) {
    const h = await hub(t);
    await seedChat(h);
    await connectPhone(h);
    const { twilio } = h.world;
    twilio.plans.push({ keys: [], hold: true });
    if (placing) twilio.faults.startDelayMs = 500;
    const alertId = (await raise(h, h.owner)).value!.alertId;
    await (placing ? reaches(h, alertId, "calling") : talking(h));
    await h.alerts(h.owner, { action: "phone.disconnect" });
    if (placing) await h.alerts(h.owner, { action: "close", alertId });
    await until(async () => (await stateOf(h, alertId))?.calls[0]?.status === "canceled", "the call to end");
    await until(() => h.world.calls[0] && !twilio.live(), "the phone to stop ringing");
    await pause(400);
    assert.equal(h.world.calls.length, 1, "no call without a phone");
    if (!placing) assert.equal((await stateOf(h, alertId))?.phone, false);
    await h.close();
  }
});

test("a call that goes on is not cut off by another alert, however long it lasts", async (t) => {
  const { h, twilio } = await alerted(t, [{ keys: [], hold: true }, { keys: ["1"] }]);
  const first = await talking(h);
  const second = (await raise(h, h.owner, "Second alert")).value!.alertId;
  // Twice as long as a call Twilio says nothing about would hold it back.
  await pause(2_500);
  assert.deepEqual([first.status, h.world.calls.length], ["in-progress", 1]);
  twilio.press(first, "1");
  await reaches(h, second, "acknowledged");
});

test("a long message still fits the call Twilio takes without Studio", () => {
  const long = `${"A & B < C ".repeat(150)}`.slice(0, 1_000);
  const twiml = callTwiml(spokenAlert("@taylor", "Deploy monitoring", long));
  assert.ok(twiml.length <= 3_900, String(twiml.length));
  assert.match(twiml, /Urgent alert from taylor in the chat Deploy monitoring\./);
  const colored = callTwiml(spokenAlert("@taylor", "", "\u001b[31mERROR\u001b[0m disk\u0007 full"));
  assert.doesNotMatch(colored, /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/, "nothing XML cannot carry");
  assert.match(colored, /ERROR disk  full/);
  assert.match(callTwiml(spokenAlert("@taylor", "", "Disk full.")), /Urgent alert from taylor\. Disk full\..*Urgent alert from taylor\. Disk full\./s, "read twice when it fits");
});

test("markup in an alert is read as words, in a voice of its language", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  await connectPhone(h);
  h.world.twilio.plans.push({ keys: ["1"] });
  const alertId = (await raise(h, h.owner, "Диск <b>полон</b> {{flow.data.ref}} & \"всё\"")).value!.alertId;
  await reaches(h, alertId, "acknowledged");
  const [{ said }] = h.world.calls;
  assert.match(said[0], /Диск\s+b полон\s+\/b\s+\{\{flow\.data\.ref\}\}\s+"всё"$/);
  const data = h.world.twilio.runs[0].context.flow.data;
  assert.deepEqual([data.voice, data.language], ["Polly.Tatyana", "ru-RU"]);
});

// --- test calls ------------------------------------------------------------------

test("a test call before Save: 1 on it is shown, Save keeps it, and a change of phone reuses the saved keys", async (t) => {
  // The settings redesign (the User, 2026-11-15): the phone is "Ready" only
  // once a test call reached her, and changing the phone needs no keys again.
  const h = await hub(t);
  h.world.twilio.plans.push({ keys: [], hold: true });
  const tried = await tryPhone(h, { from: PHONE.from, to: "+357 99 000 222" });
  assert.equal(tried.value?.test.state, "calling", JSON.stringify(tried));
  const placed = await talking(h);
  assert.match(placed.said[0], /test call from AccordAgents/);
  h.world.twilio.press(placed, "2");
  await pause(100);
  assert.equal((await testState(h, tried.value!.testId))?.state, "calling", "2 hears it again");
  h.world.twilio.press(placed, "1");
  assert.equal((await testEnds(h, tried.value!.testId)).state, "pressed");
  await pause(200);
  assert.equal((await testState(h, tried.value!.testId))?.state, "pressed", "the call ending after 1 does not undo it");
  assert.equal((await h.alerts(h.owner, { action: "phone.try-status", testId: "gone" })).ok, false);

  const saved = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "phone.save", accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, ...PHONE, testId: tried.value!.testId });
  assert.equal(saved.value?.phone?.lastTest?.state, "pressed", "the test she just made is the phone's last test");
  assert.equal(saved.value?.phone?.accountName, "My first account");

  // No keys pasted: the saved ones are used, and the dialog is told so.
  const again = await h.alerts<{ saved?: boolean; accountName: string }>(h.owner, { action: "phone.check" });
  assert.deepEqual([again.ok, again.value?.saved, again.value?.accountName], [true, true, "My first account"]);
  const moved = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "phone.save", from: PHONE.from, to: "+357 99 000 111" });
  assert.equal(moved.value?.phone?.to, "+35799000111", JSON.stringify(moved));
  assert.equal(moved.value?.phone?.lastTest, undefined, "a test of another phone proves nothing about this one");

  // A test of the saved phone from the page: its outcome lands in the settings.
  const test = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "phone.test" });
  assert.equal(test.value?.phone?.lastTest?.state, "calling");
  const after = await until(async () => { const view = await settingsOf(h); return view?.phone?.lastTest?.state !== "calling" ? view : undefined; }, "the test call to end");
  assert.equal(after.phone?.lastTest?.state, "no-answer");
  // Answered, but no 1.
  h.world.twilio.plans.push({ keys: [] });
  assert.equal((await testEnds(h, (await tryPhone(h)).value!.testId)).state, "not-pressed");
  // Keys pasted wrong are refused, not mixed with the saved ones.
  assert.equal((await h.alerts(h.owner, { action: "phone.check", accountSid: "nope" })).ok, false);
});

test("one test call at a time, and one left ringing by a restart does not stay \"calling\"", async (t) => {
  const dir = await temporaryDir(t);
  const first = await hub(t, { dir });
  await connectPhone(first);
  first.world.twilio.plans.push({ keys: [], hold: true }, { keys: [], hold: true });
  // Two asked at the same moment: one rings, the other is refused.
  const both = await Promise.all([tryPhone(first), tryPhone(first)]);
  assert.deepEqual(both.map((answer) => answer.ok).sort(), [false, true]);
  first.world.twilio.hangUp(await talking(first));
  await testEnds(first, both.find((answer) => answer.ok)!.value!.testId);
  assert.equal(first.world.calls.length, 1, "one call placed");
  const ringing = await first.alerts<UrgentAlertSettingsView>(first.owner, { action: "phone.test" });
  assert.equal(ringing.value?.phone?.lastTest?.state, "calling");
  // A second one while it rings is refused: each is billed, two would ring at once.
  const again = await tryPhone(first);
  assert.deepEqual([again.ok, again.error?.message], [false, "A call is still ringing. Wait for it to end."]);
  await first.close();
  const second = await hub(t, { dir, owner: first.owner });
  const after = await until(async () => { const view = await settingsOf(second); return view?.phone?.lastTest?.state === "failed" ? view : undefined; }, "the test left ringing to end");
  assert.match(after.phone?.lastTest?.error ?? "", /restarted during the test call/);
  assert.equal(after.phone?.lastTest?.lost, true, "a lost result, not a failed call");
});

test("saved keys Twilio refuses on a test call mark the phone, so the page never says Ready beside them", async (t) => {
  const h = await hub(t);
  await connectPhone(h);
  const stored = (await h.storage.hub().document("urgent-alerts"))?.value as { phone: { authToken: string } };
  stored.phone.authToken = "b".repeat(32);
  await h.storage.hub().setDocument("urgent-alerts", stored, new Date().toISOString());
  const test = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "phone.test" });
  assert.equal(test.ok, true);
  assert.equal(test.value?.phone?.lastTest?.state, "failed");
  assert.equal(test.value?.phone?.error, "Twilio no longer accepts these keys. Connect the phone again.");
  // A test placed with other keys (pasted, same account) is not the saved phone's test.
  await testEnds(h, (await tryPhone(h)).value!.testId);
  assert.equal((await settingsOf(h))?.phone?.lastTest?.state, "failed", "still the saved keys' own result");
});

test("keys Twilio refuses while a test call rings end it as a failure and mark the phone", async (t) => {
  const h = await hub(t);
  await connectPhone(h);
  h.world.twilio.plans.push({ keys: [], hold: true });
  await h.alerts(h.owner, { action: "phone.test" });
  await talking(h);
  h.world.twilio.faults.revoked = true;
  const view = await until(async () => { const current = await settingsOf(h); return current?.phone?.lastTest?.state === "failed" ? current : undefined; }, "the refused keys to end the test");
  assert.equal(view.phone?.lastTest?.lost, undefined, "known, not lost");
  assert.equal(view.phone?.error, "Twilio no longer accepts these keys. Connect the phone again.");
});

test("a test call whose end never came neither blocks nor overwrites a newer one, nor a test of other numbers", async (t) => {
  for (const other of [undefined, { from: PHONE.from, to: "+35799000000" }]) {
    const clock = { shift: 0 };
    const h = await hub(t, { clock });
    await connectPhone(h);
    h.world.twilio.plans.push({ keys: [], hold: true }, { keys: [], hold: true });
    await h.alerts(h.owner, { action: "phone.test" });
    const older = await talking(h);
    // Twilio says nothing about it for longer than a call is waited for.
    h.world.twilio.faults.callReads = 1_000;
    clock.shift = 2 * 60_000;
    const newer = await until(async () => {
      const answer = await (other ? tryPhone(h, other) : h.alerts(h.owner, { action: "phone.test" }));
      return answer.ok ? answer : undefined;
    }, "the line to be free");
    assert.equal(newer.ok, true);
    h.world.twilio.faults.callReads = 0;
    // 1 on the saved phone's own newest test is its result, whatever ends beside it.
    h.world.twilio.press(other ? older : await talking(h, 1), "1");
    await until(async () => (await settingsOf(h))?.phone?.lastTest?.state === "pressed", "1 to count");
    for (const call of h.world.calls) h.world.twilio.hangUp(call);
    await pause(150);
    assert.equal((await settingsOf(h))?.phone?.lastTest?.state, "pressed");
    await h.close();
  }
});

test("a test call Twilio stops answering about ends as failed, and the next one may start", async (t) => {
  const h = await hub(t);
  h.world.twilio.faults.callReads = 1_000;
  const done = await testEnds(h, (await tryPhone(h)).value!.testId, 8_000);
  assert.deepEqual([done.state, done.lost], ["failed", true], "how it went is unknown, not a failed call");
  h.world.twilio.faults.callReads = 0;
  assert.equal((await tryPhone(h)).ok, true);
});
