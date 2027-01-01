import assert from "node:assert/strict";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import type { ArtifactReadResult } from "../../shared/types";
import { CONVERSATION_ID, expectError, expectOk, expectPublished, harness, SQLITE_EXECUTABLE } from "./artifacts/test/artifactFixtures";
import { decisionsUpdateSql } from "./artifactStore";
import { runCommand } from "./command";
import { UserLocks, type UserLocksDeps } from "./userLocks";

const CONTENT = "# Export\n\nSaved in one action: messages and pictures.\n\n## Where\n\nIt stands in the menu.";

async function paper(t: test.TestContext, wrap = (service: ReturnType<UserLocksDeps["artifacts"]>) => service) {
  const { service, cleanup, dbPath } = await harness();
  t.after(cleanup);
  const created = expectPublished(expectOk(await service.create("gera", { conversationId: CONVERSATION_ID, name: "Plan", content: CONTENT })));
  const at = { conversationId: CONVERSATION_ID, artifactId: created.summary.id };
  const system = { time: 1_000_000, asked: 0, confirmed: true };
  const start = () => new UserLocks({
    artifacts: () => wrap(service), now: () => system.time,
    confirm: async () => { system.asked += 1; return { confirmed: system.confirmed }; }
  });
  const read = async () => expectPublished(expectOk(await service.read("user", at)));
  const lock = async (locks: UserLocks, words: string): Promise<string> => {
    const { version, locks: before } = await read();
    const from = documentWords(version.content).text.indexOf(words);
    const after = expectPublished(expectOk(await locks.lock({ ...at, versionEventId: version.versionEventId, from, to: from + words.length })));
    return after.locks!.find(({ id }) => !before?.some((one) => one.id === id))!.id;
  };
  const revise = (baseVersion: number, content: string) => service.revise("gera", { ...at, baseVersion, content });
  const ask = async (lockId: string, to: string) => expectOk(await service.askLockedChange("gera", { ...at, lockId, to }));
  // As the server writes it with her message (hubOps/paperAnswers.ts).
  const allow = async () => runCommand(SQLITE_EXECUTABLE, ["-bail", dbPath], {
    input: decisionsUpdateSql(at.artifactId, (await read()).decisions!.map((one) => ({ ...one, answer: { option: "Allow this change", at: "2026-12-31T01:00:00.000Z", messageId: "m" } }))), primeLoginShellEnv: false
  });
  return { at, system, start, read, lock, revise, ask, allow };
}
const quotes = ({ locks }: Pick<Extract<ArtifactReadResult, { lifecycle: "published" }>, "locks">) => locks?.map(({ passage }) => passage.quote).sort();

test("a lock set in the last minute is undone without her finger, and that once", async (t) => {
  const { at, system, start, read, lock } = await paper(t);
  const locks = start();
  const lockId = await lock(locks, "one action");
  system.time += 60_000;
  expectOk(await locks.undo({ ...at, lockId }));
  assert.deepEqual([system.asked, quotes(await read())], [0, undefined]);
  expectOk(await locks.undo({ ...at, lockId }));
  assert.equal(system.asked, 1, "used once");
});

test("any other lock asks for her finger, and stays without it", async (t) => {
  const { at, system, start, read, lock } = await paper(t);
  system.confirmed = false;
  const locks = start();
  const refused = async (by: UserLocks, lockId: string, what: string): Promise<void> => {
    const before = system.asked;
    const answer = await by.undo({ ...at, lockId });
    assert.deepEqual([answer.ok, system.asked], [false, before + 1], what);
  };
  const older = await lock(locks, "one action");
  await refused(start(), older, "set before the app started again");
  system.time += 60_001;
  const fresh = await lock(locks, "It stands in the menu.");
  await refused(locks, older, "set more than a minute ago, beside one just set");
  assert.equal((await locks.undo({ ...at, artifactId: "another", lockId: fresh })).ok, false, "named as another paper's");
  const byHand = system.asked;
  expectError(await locks.unlock({ ...at, lockId: fresh }), "not_confirmed");
  assert.equal(system.asked, byHand + 1, "the lock itself pressed");
  system.time -= 10 * 60_000;
  await refused(locks, fresh, "the clock was turned back");
  system.time += 10 * 60_000;
  await refused(locks, fresh, "asked to be undone before");
  assert.deepEqual(quotes(await read()), ["It stands in the menu.", "one action"]);
});

test("undone, a lock gives back the locks it had joined, in a version that came since too", async (t) => {
  const { at, system, start, read, lock, revise } = await paper(t);
  const locks = start();
  await lock(locks, "one action");
  await lock(locks, "messages");
  system.time += 10 * 60_000;
  const before = (await read()).locks!;
  const wide = await lock(locks, "action: messages and pictures");
  assert.deepEqual(quotes(await read()), ["one action: messages and pictures"]);
  expectOk(await revise(1, `Intro.\n\n${CONTENT}`));
  expectOk(await locks.undo({ ...at, lockId: wide }));
  const after = (await read()).locks!;
  assert.deepEqual([system.asked, quotes(await read()), after.map(({ id }) => id).sort()], [0, ["messages", "one action"], before.map(({ id }) => id).sort()]);
  expectError(await revise(2, CONTENT.replace("one action", "two steps")), "text_locked");
  expectOk(await revise(2, CONTENT.replace("pictures", "files")));
});

test("a lock she pressed to take off stands again on ⌘Z as it was, with what is asked and what it had joined", async (t) => {
  const { at, system, start, read, lock, revise, ask } = await paper(t);
  const locks = start();
  const narrow = await lock(locks, "one action");
  const wide = await lock(locks, "action: messages");
  await ask(wide, "one action: pictures");
  const before = (await read()).locks;
  expectOk(await locks.unlock({ ...at, lockId: wide }));
  expectOk(await revise(1, `Intro.\n\n${CONTENT}`));
  expectOk(await locks.undo({ ...at, lockId: wide }));
  const [stands] = (await read()).locks!;
  assert.deepEqual([stands!.id, stands!.asked, stands!.passage.quote, system.asked], [wide, before![0]!.asked, "one action: messages", 1]);
  expectOk(await locks.undo({ ...at, lockId: wide }));
  assert.deepEqual([(await read()).locks!.map(({ id }) => id), system.asked], [[narrow], 1], "set by her within the minute");
});

test("a change she allowed goes with the lock: back again, the text is locked and nothing is asked", async (t) => {
  const { at, start, read, lock, revise, ask, allow } = await paper(t);
  const locks = start();
  const lockId = await lock(locks, "one action");
  const stands = async () => { const { locks: [one] = [], summary } = await read(); return [one?.id, one?.asked, summary.openDecisions]; };
  await ask(lockId, "two steps");
  await allow();
  expectOk(await locks.unlock({ ...at, lockId }));
  expectOk(await locks.undo({ ...at, lockId }));
  assert.deepEqual(await stands(), [lockId, undefined, undefined]);
  await ask(lockId, "two steps");
  await allow();
  expectOk(await locks.undo({ ...at, lockId: await lock(locks, "action: messages") }));
  assert.deepEqual(await stands(), [lockId, undefined, undefined], "joined by another one, which is undone");
  expectError(await revise(1, CONTENT.replace("one action", "two steps")), "text_locked");
});

test("a lock set while another one is on its way back takes that one in, and gives it back", async (t) => {
  const { at, start, read, lock } = await paper(t, (service) => ({
    read: (...args) => service.read(...args), unlock: (...args) => service.unlock(...args),
    lock: async (actor, request) => { if (request.back) await new Promise((done) => setTimeout(done, 50)); return service.lock(actor, request); }
  }));
  const locks = start();
  const narrow = await lock(locks, "one action");
  expectOk(await locks.unlock({ ...at, lockId: narrow }));
  const back = locks.undo({ ...at, lockId: narrow });
  const wide = await lock(locks, "action: messages");
  expectOk(await back);
  expectOk(await locks.undo({ ...at, lockId: wide }));
  assert.deepEqual((await read()).locks!.map(({ id }) => id), [narrow]);
});

test("text that changed while its lock was off is not locked again", async (t) => {
  const { at, start, read, lock, revise } = await paper(t);
  const locks = start();
  const lockId = await lock(locks, "one action");
  expectOk(await locks.unlock({ ...at, lockId }));
  expectOk(await revise(1, CONTENT.replace("one action", "two steps")));
  expectError(await locks.undo({ ...at, lockId }), "invalid_request");
  assert.equal(quotes(await read()), undefined);
});

test("a lock that a server of an older program named itself asks for her finger", async (t) => {
  const { at, system, start, lock } = await paper(t, (service) => ({
    read: (...args) => service.read(...args), unlock: (...args) => service.unlock(...args),
    lock: (actor, { lockId: _unknown, ...request }) => service.lock(actor, request)
  }));
  const locks = start();
  expectOk(await locks.undo({ ...at, lockId: await lock(locks, "one action") }));
  assert.equal(system.asked, 1);
});

test("locks that cannot stand again keep the one that joined them", async (t) => {
  const { at, start, read, lock } = await paper(t, (service) => ({
    read: (...args) => service.read(...args), lock: (...args) => service.lock(...args),
    unlock: (actor, request) => service.unlock(actor, { ...request, back: request.back && { ...request.back, version: 7 } })
  }));
  const locks = start();
  await lock(locks, "one action");
  const wide = await lock(locks, "action: messages");
  expectError(await locks.undo({ ...at, lockId: wide }), "invalid_request");
  assert.deepEqual(quotes(await read()), ["one action: messages"]);
});
