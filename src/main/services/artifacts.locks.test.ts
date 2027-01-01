import assert from "node:assert/strict";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import type { ArtifactReadResult, AskLockedChangeRequest } from "../../shared/types";
import { answeredSql, CONVERSATION_ID, expectError, expectOk, expectPublished, harness, SQLITE_EXECUTABLE } from "./artifacts/test/artifactFixtures";
import { runCommand } from "./command";

const CONTENT = "# Export\n\nSaved in one action: messages and pictures.\n\n## Where\n\nIt stands in the menu.";

async function documentWith(t: test.TestContext) {
  const h = await harness();
  t.after(h.cleanup);
  const created = expectPublished(expectOk(await h.service.create("gera", { conversationId: CONVERSATION_ID, name: "Plan", content: CONTENT })));
  const at = { conversationId: CONVERSATION_ID, artifactId: created.summary.id };
  const lock = async (words: string, actor = "user") => {
    const { version } = expectPublished(expectOk(await h.service.read("user", at)));
    const from = documentWords(version.content).text.indexOf(words);
    return h.service.lock(actor, { ...at, versionEventId: version.versionEventId, from, to: from + words.length });
  };
  const revise = (actor: string, baseVersion: number, content: string) => h.service.revise(actor, { ...at, baseVersion, content });
  return { h, at, lock, revise };
}
const quotes = (read: ArtifactReadResult) => expectPublished(read).locks?.map(({ passage }) => passage.quote);

test("a version keeps locked text or is refused with that text named; the lock follows it", async (t) => {
  const { h, at, lock, revise } = await documentWith(t);
  assert.deepEqual(quotes(expectOk(await lock("ne actio"))), ["one action"]);
  const refused = expectError(await revise("gera", 1, CONTENT.replace("one action", "two steps")), "text_locked");
  assert.match(refused.message, /Nothing was saved[\s\S]*- "one action" became "two steps"[\s\S]*app_paper_request_change/);
  assert.match(expectError(await revise("user", 1, CONTENT.replace("one action", "two steps")), "text_locked").message, /remove the lock first/);
  assert.equal(expectOk(await h.service.read("gera", at)).summary.headVersion, 1);
  const moved = expectOk(await revise("gera", 1, `Intro.\n\n${CONTENT}`));
  assert.deepEqual(quotes(moved), ["one action"]);
  assert.equal(quotes(expectOk(await h.service.read("user", { ...at, version: 1 }))), undefined, "an earlier version has no locks");
});

test("locks that meet become one; only the User sets and removes them", async (t) => {
  const { h, at, lock, revise } = await documentWith(t);
  expectOk(await lock("one action"));
  assert.deepEqual(quotes(expectOk(await lock("action: messages"))), ["one action: messages"]);
  assert.deepEqual(quotes(expectOk(await lock("messages"))), ["one action: messages"], "inside a lock: nothing to add");
  assert.deepEqual(quotes(expectOk(await lock("It stands in the menu."))), ["one action: messages", "It stands in the menu."]);
  expectError(await lock("Export", "gera"), "access_denied");
  const [first, second] = expectPublished(expectOk(await h.service.read("user", at))).locks!;
  expectError(await h.service.unlock("gera", { ...at, lockId: first.id }), "access_denied");
  assert.deepEqual(quotes(expectOk(await h.service.unlock("user", { ...at, lockId: first.id }))), ["It stands in the menu."]);
  assert.equal(quotes(expectOk(await h.service.unlock("user", { ...at, lockId: second.id }))), undefined);
  expectOk(await revise("gera", 1, "All new."));
});

test("text beside a lock set while papers showed the stars of emphasis is locked and unlocked where it stands", async (t) => {
  const { h, at, lock, revise } = await documentWith(t);
  expectOk(await revise("gera", 1, CONTENT.replace("# Export", "# Export\n\nFor *all*, *always*.")));
  expectOk(await lock("messages"));
  const [{ id, passage }] = expectPublished(expectOk(await h.service.read("user", at))).locks!;
  const old = { id, setAt: "", passage: { ...passage, from: passage.from + 4, to: passage.to + 4, before: passage.before.replace("all, always", "*all*, *always*") } };
  const asOnce = (): Promise<unknown> => runCommand(SQLITE_EXECUTABLE, ["-bail", h.dbPath], { input: `update artifacts set locks_json = '${JSON.stringify([old])}' where id = '${at.artifactId}';`, primeLoginShellEnv: false });
  await asOnce();
  assert.deepEqual(quotes(expectOk(await lock("and"))), ["messages", "and"], "four letters further the old lock would hold it");
  await asOnce();
  const { version } = expectPublished(expectOk(await h.service.read("user", at)));
  const from = documentWords(version.content).text.indexOf("messages");
  assert.deepEqual(quotes(expectOk(await h.service.unlock("user", { ...at, versionEventId: version.versionEventId, from, to: from + "messages".length }))), undefined);
});

test("text around a piece a member asks to change is locked once the User answered that", async (t) => {
  const { h, at, lock } = await documentWith(t);
  expectOk(await lock("action: messages"));
  const [asking] = expectPublished(expectOk(await h.service.read("user", at))).locks!;
  expectOk(await h.service.askLockedChange("gera", { ...at, lockId: asking.id, to: "step: messages" }));
  assert.match(expectError(await lock("one action: messages and"), "invalid_request").message, /^@gera asks to change a part of this text/);
  const open = expectOk(await h.service.read("user", at));
  assert.deepEqual([quotes(open), open.summary.openDecisions], [["action: messages"], 1]);
  expectOk(await h.service.askLockedChange("gera", { ...at, lockId: asking.id, withdraw: true }));
  assert.deepEqual(quotes(expectOk(await lock("one action: messages and"))), ["one action: messages and"]);
});

test("a request she refused long ago starts no Draft when other text of the paper is locked", async (t) => {
  const { h, at, lock } = await documentWith(t);
  expectOk(await lock("one action"));
  const [asking] = expectPublished(expectOk(await h.service.read("user", at))).locks!;
  const asked = expectPublished(expectOk(await h.service.askLockedChange("gera", { ...at, lockId: asking.id, to: "two steps" })));
  assert.equal(asked.summary.paper!.status, "draft");
  // As the papers of before statuses have it: refused, kept on its lock, and published so.
  const refused = asked.decisions!.map((one) => ({ ...one, answer: { option: "Keep as it is", at: "2026-12-31T01:00:00.000Z", messageId: "m" } }));
  await runCommand(SQLITE_EXECUTABLE, ["-bail", h.dbPath], { input: answeredSql(at.artifactId, refused), primeLoginShellEnv: false });
  const { version } = expectPublished(expectOk(await h.service.read("gera", at)));
  expectOk(await h.service.publishDraft("gera", { ...at, versionEventId: version.versionEventId }));
  const locked = expectPublished(expectOk(await lock("It stands in the menu.")));
  assert.deepEqual([locked.summary.paper!.status, quotes(locked)], ["published", ["one action", "It stands in the menu."]]);
});

test("the User unlocks a part of locked text: the rest stays locked, and what was asked about it is asked no more", async (t) => {
  const { h, at, lock, revise } = await documentWith(t);
  const { version, locks } = expectPublished(expectOk(await lock("one action: messages and pictures.")));
  expectOk(await h.service.askLockedChange("gera", { ...at, lockId: locks![0].id, to: "two steps" }));
  const from = documentWords(CONTENT).text.indexOf("messages");
  const part = { ...at, versionEventId: version.versionEventId, from, to: from + "messages".length };
  expectError(await h.service.unlock("gera", part), "access_denied");
  const open = expectOk(await h.service.unlock("user", part));
  assert.deepEqual([quotes(open), open.summary.openDecisions, open.summary.headVersion], [["one action:", "and pictures."], undefined, 1]);
  expectError(await revise("gera", 1, CONTENT.replace("one action", "two steps")), "text_locked");
  assert.deepEqual(quotes(expectOk(await revise("gera", 1, CONTENT.replace("messages", "words, files")))), ["one action:", "and pictures."]);
  expectError(await h.service.unlock("user", part), "stale_version");
  assert.deepEqual(quotes(expectOk(await lock("words, files"))), ["one action: words, files and pictures."]);
});

test("text selected in a version that is no longer the current one is not locked", async (t) => {
  const { h, at, revise } = await documentWith(t);
  const { version } = expectPublished(expectOk(await h.service.read("user", at)));
  expectOk(await revise("gera", 1, `${CONTENT} More.`));
  expectError(await h.service.lock("user", { ...at, versionEventId: version.versionEventId, from: 0, to: 6 }), "stale_version");
});

test("a member asks to change locked text; what the User allowed goes through once, in those words", async (t) => {
  const { h, at, lock } = await documentWith(t);
  const { id: lockId } = expectPublished(expectOk(await lock("one action"))).locks![0];
  const ask = (actor: string, request: Partial<AskLockedChangeRequest>) => h.service.askLockedChange(actor, { ...at, lockId, ...request });
  const read = async () => expectPublished(expectOk(await h.service.read("user", at)));
  const revise = async (actor: string, content: string) => {
    const { version: { version, versionEventId } } = await read();
    return h.service.revise(actor, { ...at, baseVersion: version, baseVersionEventId: versionEventId, content });
  };
  for (const wrong of [{}, { to: "one  action" }, { to: "two steps", lockId: "none" }, { to: "```decision\nid: a\n```" }]) expectError(await ask("gera", wrong), "invalid_request");
  expectOk(await ask("gera", { to: "steps" }));
  expectOk(await ask("gera", { to: "two steps", why: "It takes two." }));
  const asked = await read();
  assert.deepEqual([asked.locks![0].asked?.to, asked.locks![0].asked?.why, asked.locks![0].asked?.by], ["two steps", "It takes two.", "gera"]);
  assert.equal(asked.summary.openDecisions, 1, "the earlier wording is asked no more");
  assert.deepEqual([asked.version.draft, asked.version.note], [true, "It takes two."], "the Draft says what it is for");
  // As the server writes it with her message (hubOps/paperAnswers.ts).
  const answer = (option: string) => runCommand(SQLITE_EXECUTABLE, ["-bail", h.dbPath], {
    input: answeredSql(at.artifactId, asked.decisions!.map((one) => ({ ...one, answer: { option, at: "2026-12-31T01:00:00.000Z", messageId: "m" } }))), primeLoginShellEnv: false
  });
  const [two, other] = ["two steps", "2 steps"].map((words) => CONTENT.replace("one action", words));
  expectError(await revise("gera", two), "text_locked");
  await answer("Keep as it is");
  expectError(await revise("gera", two), "text_locked");
  expectError(await ask("gera", { withdraw: true }), "decision_made");
  await answer("Allow this change");
  expectError(await revise("gera", other), "text_locked");
  const changed = expectPublished(expectOk(await revise("gera", two)));
  assert.deepEqual(changed.locks?.map(({ passage, asked: open }) => [passage.quote, open]), [["two steps", undefined]]);
  assert.equal(changed.summary.openDecisions, undefined);
  expectError(await revise("gera", CONTENT), "text_locked");
  expectOk(await ask("gera", { to: "three steps" }));
  expectOk(await ask("gera", { withdraw: true }));
  assert.equal((await read()).locks![0].asked, undefined);
});
