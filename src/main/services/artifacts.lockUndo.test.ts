import assert from "node:assert/strict";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import type { ArtifactReadResult, ArtifactResult } from "../../shared/types";
import { answeredSql, CONVERSATION_ID, expectError, expectOk, expectPublished, harness, SQLITE_EXECUTABLE } from "./artifacts/test/artifactFixtures";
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
  /** A piece of the text as it stands, as she selects it to unlock. */
  const piece = async (words: string) => {
    const { version } = await read();
    const from = documentWords(version.content).text.indexOf(words);
    return { ...at, versionEventId: version.versionEventId, from, to: from + words.length };
  };
  const revise = async (content: string) => {
    const { version: { version, versionEventId } } = await read();
    return service.revise("gera", { ...at, baseVersion: version, baseVersionEventId: versionEventId, content });
  };
  const ask = async (lockId: string, to: string) => expectOk(await service.askLockedChange("gera", { ...at, lockId, to }));
  // As the server writes it with her message (hubOps/paperAnswers.ts).
  const askPiece = async (oldText: string, newText: string) => expectOk(await service.askLockedChange("gera", { ...at, lockId: "", piece: { oldText, newText } }));
  const answer = async (option: string) => runCommand(SQLITE_EXECUTABLE, ["-bail", dbPath], {
    input: answeredSql(at.artifactId, (await read()).decisions!.map((one) => ({ ...one, answer: { option, at: "2026-12-31T01:00:00.000Z", messageId: "m" } }))), primeLoginShellEnv: false
  });
  const allow = () => answer("Allow this change");
  return { at, system, start, read, lock, piece, revise, ask, askPiece, allow, answer };
}
/** A server of an older program: it names a lock itself, tells nothing of the locks that went and puts none back. */
function older(service: ReturnType<UserLocksDeps["artifacts"]>): ReturnType<UserLocksDeps["artifacts"]> {
  const answer = (given: ArtifactResult<ArtifactReadResult>): ArtifactResult<ArtifactReadResult> =>
    (given.ok && given.value.lifecycle === "published" ? { ok: true, value: { ...given.value, replaced: undefined } } : given);
  return {
    read: (...args) => service.read(...args),
    lock: async (actor, { back: _back, lockId: _lockId, ...request }) => answer(await service.lock(actor, request)),
    unlock: async (actor, request) => answer(await service.unlock(actor, "lockId" in request ? { ...request, back: undefined } : request))
  };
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
  expectOk(await revise(`Intro.\n\n${CONTENT}`));
  expectOk(await locks.undo({ ...at, lockId: wide }));
  const after = (await read()).locks!;
  assert.deepEqual([system.asked, quotes(await read()), after.map(({ id }) => id).sort()], [0, ["messages", "one action"], before.map(({ id }) => id).sort()]);
  expectError(await revise(CONTENT.replace("one action", "two steps")), "text_locked");
  expectOk(await revise(CONTENT.replace("pictures", "files")));
});

test("a lock she pressed to take off stands again on ⌘Z as it was, with what is asked and what it had joined", async (t) => {
  const { at, system, start, read, lock, revise, ask } = await paper(t);
  const locks = start();
  const narrow = await lock(locks, "one action");
  const wide = await lock(locks, "action: messages");
  await ask(wide, "one action: pictures");
  const before = (await read()).locks;
  expectOk(await locks.unlock({ ...at, lockId: wide }));
  expectOk(await revise(`Intro.\n\n${CONTENT}`));
  expectOk(await locks.undo({ ...at, lockId: wide }));
  const [stands] = (await read()).locks!;
  assert.deepEqual([stands!.id, stands!.asked, stands!.passage.quote, system.asked], [wide, before![0]!.asked, "one action: messages", 1], "the same request: her answer that is not sent yet names it");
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
  expectError(await revise(CONTENT.replace("one action", "two steps")), "text_locked");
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

test("a part she unlocked is locked again on ⌘Z, in the very lock it was unlocked from", async (t) => {
  const { at, system, start, read, lock, piece, revise, ask } = await paper(t);
  const locks = start();
  const whole = await lock(locks, "one action: messages and pictures");
  const { locks: before } = await read();
  const open = async (words: string): Promise<string> => {
    const were = (await read()).locks!;
    const after = expectPublished(expectOk(await locks.unlock(await piece(words)))).locks ?? [];
    return were.find(({ id }) => !after.some((one) => one.id === id))!.id;
  };
  assert.equal(await open("messages"), whole);
  assert.deepEqual([quotes(await read()), system.asked], [["and pictures", "one action:"], 1]);
  expectOk(await locks.undo({ ...at, lockId: whole }));
  assert.deepEqual([(await read()).locks, system.asked], [before, 1]);
  expectError(await revise(CONTENT.replace("messages", "words")), "text_locked");
  // Locked again by hand it is one lock with what was left; undone, these are two again.
  await open("messages");
  const parts = (await read()).locks;
  expectOk(await locks.undo({ ...at, lockId: await lock(locks, "messages") }));
  assert.deepEqual([(await read()).locks, system.asked], [parts, 2]);
  // What a member asks about one of the parts would be lost.
  await ask(parts![0]!.id, "two steps:");
  assert.match(expectError(await locks.undo({ ...at, lockId: whole }), "text_locked").message, /^@gera asks/);
  // A selection in an older version is refused before she is asked.
  const old = await piece("pictures");
  expectOk(await revise(`Intro.\n\n${CONTENT}`));
  expectError(await locks.unlock(old), "stale_version");
  assert.equal(system.asked, 2);
});

test("one press that unlocked parts of two locks is undone as one, on a server of an older program too", async (t) => {
  for (const isOlder of [false, true]) {
    const { at, start, read, lock, piece } = await paper(t, (service) => (isOlder ? older(service) : service));
    const locks = start();
    const first = await lock(locks, "one action");
    const second = await lock(locks, "messages and pictures");
    const { locks: before } = await read();
    expectOk(await locks.unlock(await piece("action: messages")));
    assert.deepEqual(quotes(await read()), ["and pictures", "one"]);
    expectOk(await locks.undo({ ...at, lockId: second }));
    assert.deepEqual(quotes(await read()), ["messages and pictures", "one action"]);
    if (!isOlder) assert.deepEqual((await read()).locks, before);
    expectError(await locks.undo({ ...at, artifactId: "another", lockId: first }), "not_found");
  }
});

test("text that changed while its lock was off is not locked again", async (t) => {
  const { at, start, read, lock, revise } = await paper(t);
  const locks = start();
  const lockId = await lock(locks, "one action");
  expectOk(await locks.unlock({ ...at, lockId }));
  expectOk(await revise(CONTENT.replace("one action", "two steps")));
  expectError(await locks.undo({ ...at, lockId }), "invalid_request");
  assert.equal(quotes(await read()), undefined);
});

test("on a server of an older program ⌘Z on a lock asks for her finger, and opens nothing that was locked before", async (t) => {
  const { at, system, start, read, lock } = await paper(t, older);
  const locks = start();
  await lock(locks, "one action");
  expectOk(await locks.undo({ ...at, lockId: await lock(locks, "action: messages") }));
  assert.deepEqual([system.asked, quotes(await read())], [1, ["one action"]]);
});

test("what a lock joined is as the server tells, not as this computer's copy, which may be behind, shows", async (t) => {
  let held: ArtifactResult<ArtifactReadResult> | undefined;
  const { at, system, start, read, lock } = await paper(t, (service) => ({
    read: async (...args) => held ?? service.read(...args), lock: (...args) => service.lock(...args), unlock: (...args) => service.unlock(...args)
  }));
  const locks = start();
  held = { ok: true, value: await read() };
  await lock(locks, "one action");
  const wide = await lock(locks, "action: messages");
  expectOk(await locks.undo({ ...at, lockId: wide }));
  assert.deepEqual([quotes(await read()), system.asked], [["one action"], 0]);
});

test("locks that cannot stand again keep the one that joined them", async (t) => {
  const { at, start, read, lock } = await paper(t, (service) => ({
    read: (...args) => service.read(...args), lock: (...args) => service.lock(...args),
    unlock: (actor, request) => service.unlock(actor, "back" in request && request.back ? { ...request, back: { ...request.back, versionEventId: "gone" } } : request)
  }));
  const locks = start();
  await lock(locks, "one action");
  const wide = await lock(locks, "action: messages");
  expectError(await locks.undo({ ...at, lockId: wide }), "invalid_request");
  assert.deepEqual(quotes(await read()), ["one action: messages"]);
});

test("⌘Z keeps what is asked about pieces: a request that stayed on its piece with its answer, one that went while it waits", async (t) => {
  const { at, start, read, lock, piece, revise, askPiece, answer } = await paper(t);
  const locks = start();
  const lockId = await lock(locks, "one action: messages and pictures");
  const asked = async () => { const { locks: held, decisions } = await read(); return held!.flatMap(({ asks = [] }) => asks.map(({ id, from, passage }) => ({ id, from, quote: passage.quote, answer: decisions?.find((one) => one.id.endsWith(id))?.answer?.option }))); };
  await askPiece("one action", "two steps");
  await answer("Keep as it is");
  await askPiece("pictures", "files");
  const [refused, open] = await asked();
  assert.deepEqual([refused!.answer, open!.answer], ["Keep as it is", undefined]);

  // A part is unlocked, and the paper has a new version meanwhile: what she declined went with the one before.
  expectOk(await locks.unlock(await piece("pictures")));
  assert.deepEqual(await asked(), [refused]);
  expectOk(await revise(`Intro.\n\n${CONTENT}`));
  expectOk(await locks.undo({ ...at, lockId }));
  assert.deepEqual([await asked(), quotes(await read())], [[open], ["one action: messages and pictures"]]);

  // Joined by another lock, which is undone.
  await answer("Keep as it is");
  const wide = await lock(locks, "pictures.");
  expectOk(await locks.undo({ ...at, lockId: wide }));
  assert.deepEqual((await asked()).map(({ id, answer: given }) => [id, given]), [[open!.id, "Keep as it is"]]);

  // Asked anew about the part that stayed: that stands, and nothing asked before it.
  expectOk(await locks.unlock(await piece("one")));
  await askPiece("messages", "texts");
  expectOk(await locks.undo({ ...at, lockId }));
  assert.deepEqual((await asked()).map(({ from, answer: given }) => [from, given]), [["pictures", "Keep as it is"], ["messages", undefined]]);
  assert.match(expectError(await revise(CONTENT.replace("one action", "two steps")), "text_locked").message, /one/);

  // The whole lock off and on: what she answered went with it, what waits stands again.
  const [, waits] = await asked();
  expectOk(await locks.unlock({ ...at, lockId }));
  expectOk(await locks.undo({ ...at, lockId }));
  assert.deepEqual(await asked(), [waits]);
});
