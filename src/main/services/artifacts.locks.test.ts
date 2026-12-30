import assert from "node:assert/strict";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import type { ArtifactReadResult } from "../../shared/types";
import { CONVERSATION_ID, expectError, expectOk, expectPublished, harness } from "./artifacts/test/artifactFixtures";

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
  assert.match(refused.message, /Nothing was saved[\s\S]*"one action"[\s\S]*ask the User/);
  assert.match(expectError(await revise("user", 1, CONTENT.replace("one action", "two steps")), "text_locked").message, /remove its lock first/);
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

test("text selected in a version that is no longer the current one is not locked", async (t) => {
  const { h, at, revise } = await documentWith(t);
  const { version } = expectPublished(expectOk(await h.service.read("user", at)));
  expectOk(await revise("gera", 1, `${CONTENT} More.`));
  expectError(await h.service.lock("user", { ...at, versionEventId: version.versionEventId, from: 0, to: 6 }), "stale_version");
});
