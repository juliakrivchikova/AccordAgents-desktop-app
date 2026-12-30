import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import { ALLOW_LOCKED_CHANGE } from "../../shared/lockedChange";
import type { ArtifactReadResult, ArtifactResult, ChangedPiece, DecisionPlace, PhoneConfirmation, PublishedArtifactReadResult } from "../../shared/types";
import { APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "./appMcp";
import { phoneConfirmed } from "./artifacts/test/phoneConfirmed";
import { decisionsUpdateSql } from "./artifactStore";
import { localChat, published, setup, until } from "./chat/test/serverArtifactsFixtures";
import { runCommand } from "./command";
import { createDeviceIdentity } from "./deviceIdentity";
import { systemSqliteExecutable } from "./sqliteCli";

const CONTENT = "Saved in one action: messages and pictures.\n\nIt stands in the menu.";
const chat = "chat-locks";

/** What a program with a terminal does around the app. */
const sql = (dbPath: string, statements: string) => runCommand(systemSqliteExecutable(), ["-bail", dbPath], { input: statements, primeLoginShellEnv: false });
/** Writes other words into the current version's body, in place. */
const rewrite = (dbPath: string, from: string, to: string) => sql(dbPath, `
  drop trigger artifact_revision_immutable;
  update artifact_revisions set content = replace(content, '${from}', '${to}');`);

/** A document of @drew's (a cloud member) with "one action" locked by the User. */
async function lockedDocument(t: test.TestContext) {
  const file: { text?: string } = {};
  const phone = createDeviceIdentity("2026-12-31T01:00:00.000Z");
  const h = await setup(t, localChat(chat), { phone, agreedText: { load: async () => file.text, save: async (text) => { file.text = text; } } });
  const created = published(await h.desktopTool("taylor", chat, APP_ARTIFACT_CREATE_TOOL, { name: "Plan", content: CONTENT, contributors: ["drew"] }));
  const at = { conversationId: chat, artifactId: created.summary.id };
  const from = documentWords(CONTENT).text.indexOf("one action");
  const locked = published(await h.desktopArtifacts.lock("user", { ...at, versionEventId: created.version.versionEventId, from, to: from + 10 }));
  const lock = locked.locks![0];
  await until(async () => file.text ?? "", (text) => text.includes(lock.id));
  const read = async () => published(await h.desktopArtifacts.read("user", at));
  const onServer = async () => (await h.ops.artifacts.store.heldHeads([at.artifactId]))[0];
  return { h, at, lock, file, read, onServer, phone };
}
const undone = [[{ kind: "removed", text: "one" }, { kind: "added", text: "two" }, { text: " action" }]];
const undoneIn = ({ summary }: PublishedArtifactReadResult): ChangedPiece[][] | undefined => summary.restored?.changes.map(({ pieces }) => pieces);

test("a member reads which text is locked, on the computer and on a machine, and its version that touches it is refused", async (t) => {
  const { h, at, lock } = await lockedDocument(t);
  const seen = await until(() => h.machineTool("drew", chat, APP_ARTIFACT_READ_TOOL, at) as Promise<ArtifactResult<ArtifactReadResult & { lockedText?: unknown[] }>>,
    (read) => read.ok && Boolean(read.value.lockedText));
  assert.ok(seen.ok);
  assert.deepEqual(seen.value.lockedText, [{ id: lock.id, text: "one action" }]);
  assert.equal((seen.value as PublishedArtifactReadResult).locks, undefined);
  for (const [tool, member] of [[h.machineTool, "drew"], [h.desktopTool, "taylor"]] as const) {
    const refused = await tool(member, chat, APP_ARTIFACT_REVISE_TOOL, { ...at, baseVersion: 1, content: CONTENT.replace("one action", "steps") }) as ArtifactResult<unknown>;
    assert.equal(refused.ok ? "accepted" : refused.error.code, "text_locked");
  }
});

test("locked text rewritten in the computer's copy is right again on the next read, and the User is shown what was undone until she says OK", async (t) => {
  const { h, at, read } = await lockedDocument(t);
  await rewrite(h.desktopDb, "one action", "two action");
  const after = await read();
  assert.equal(after.version.content, CONTENT);
  assert.deepEqual(undoneIn(after), undone);
  assert.equal(after.summary.restored?.version, 1);
  const agents = published(await h.desktopArtifacts.read("taylor", at));
  assert.equal(agents.summary.restored, undefined, "hers alone");
  await h.desktopArtifacts.seenRestored(at);
  assert.equal((await read()).summary.restored, undefined);
});

test("locked text rewritten in the server's database, even in a version of its own, is put back there after a turn", async (t) => {
  const { h, at, read, onServer } = await lockedDocument(t);
  await sql(h.hubDb, `
    insert into artifact_revisions select 'outside', artifact_id, 2, version_event_id, '9d0b6b1c', replace(content, 'one action', 'two action'), 'taylor', null, created_at
      from artifact_revisions where artifact_id = '${at.artifactId}';
    insert into artifact_version_projection values ('${at.artifactId}', 2, 'outside');
    update artifacts set head_version = 2, locks_json = null where id = '${at.artifactId}';`);
  await h.desktopArtifacts.checkLockedText();
  const now = await onServer();
  assert.equal(now.record.headVersion, 1);
  assert.equal(now.revision.content, CONTENT);
  assert.deepEqual(now.record.locks?.map(({ passage }) => passage.quote), ["one action"]);
  assert.deepEqual(undoneIn(await read()), undone);
  // The rules take the next version as ever.
  assert.equal(published(await h.desktopTool("taylor", chat, APP_ARTIFACT_REVISE_TOOL, { ...at, baseVersion: 1, content: `${CONTENT} More.` })).version.version, 2);
});

test("a lock taken off in both databases is put back; one the User takes off stays off", async (t) => {
  const { h, at, lock, read, onServer, file } = await lockedDocument(t);
  for (const db of [h.desktopDb, h.hubDb]) await sql(db, "update artifacts set locks_json = null;");
  await h.desktopArtifacts.checkLockedText();
  const after = await until(read, (current) => Boolean(current.locks));
  assert.deepEqual(after.locks, [lock]);
  assert.deepEqual(after.summary.restored?.changes, [{ lockId: lock.id, pieces: [] }]);
  assert.deepEqual((await onServer()).record.locks, [lock]);
  await h.desktopArtifacts.seenRestored(at);
  const unlocked = published(await h.desktopArtifacts.unlock("user", { ...at, lockId: lock.id }));
  assert.equal(unlocked.locks, undefined);
  await h.desktopArtifacts.checkLockedText();
  const last = await read();
  assert.equal(last.locks, undefined);
  assert.equal(last.summary.restored, undefined);
  assert.ok(!file.text!.includes(lock.id));
});

test("a document with locked text deleted from both databases comes back", async (t) => {
  const { h, at, read, onServer } = await lockedDocument(t);
  for (const db of [h.desktopDb, h.hubDb]) await sql(db, `delete from artifact_version_projection; delete from artifact_revisions; delete from artifacts;`);
  await h.desktopArtifacts.checkLockedText();
  assert.equal((await onServer()).revision.content, CONTENT);
  const after = await until(() => h.desktopArtifacts.read("user", at), (current) => current.ok);
  assert.deepEqual(published(after).locks?.map(({ passage }) => passage.quote), ["one action"]);
  assert.deepEqual(undoneIn(await read()), [[{ kind: "removed", text: "one action" }]]);
});

test("without the server the computer's copy is put right by itself, and the server's own later", async (t) => {
  const { h, read, onServer } = await lockedDocument(t);
  await h.stopHub();
  await rewrite(h.desktopDb, "one action", "two action");
  await rewrite(h.hubDb, "one action", "two action");
  assert.equal((await read()).version.content, CONTENT);
  await h.startHub();
  await until(async () => { await h.desktopArtifacts.checkLockedText(); return onServer(); }, (now) => now.revision.content === CONTENT);
  assert.deepEqual(undoneIn(await read()), undone);
});

test("a change the User allowed here or on her phone stays, once; one allowed in the database alone is undone", async (t) => {
  const { h, at, lock, read, onServer, phone } = await lockedDocument(t);
  /** @drew asks from the machine; the place of the User's answer, as her card gives it. */
  const ask = async (newText: string): Promise<DecisionPlace> => {
    const asked = await h.machineTool("drew", chat, APP_ARTIFACT_REQUEST_CHANGE_TOOL, { ...at, lockedTextId: lock.id, newText }) as ArtifactResult<ArtifactReadResult & { lockedText: { changeAsked: unknown }[] }>;
    assert.ok(asked.ok);
    assert.deepEqual(asked.value.lockedText[0].changeAsked, { newText, askedBy: "drew", state: "open" });
    const [{ id, question }] = (await until(read, ({ locks }) => locks?.[0].asked?.to === newText)).decisions!;
    return { kind: "decision", artifactId: at.artifactId, name: "Plan", version: 1, decisionId: id, question, option: { label: ALLOW_LOCKED_CHANGE }, wording: newText };
  };
  const revise = async (from: string, to: string) => {
    const { version } = await read();
    return h.machineTool("drew", chat, APP_ARTIFACT_REVISE_TOOL, { ...at, baseVersion: version.version, content: version.content.replace(from, to) }) as Promise<ArtifactResult<unknown>>;
  };
  const settled = async () => {
    await h.desktopArtifacts.checkLockedText();
    const [now, server] = [await read(), await onServer()];
    assert.equal(server.revision.content, now.version.content);
    return [now.version.content.slice(0, 20), now.locks?.[0].passage.quote, Boolean(now.summary.restored)];
  };
  const send = async (device: { originId: string; publicKeyDerBase64: string }, role: "owner" | "phone", place: DecisionPlace, confirmation?: PhoneConfirmation) => {
    const comment = { id: `c-${place.decisionId}`, to: "drew-id", text: ALLOW_LOCKED_CHANGE, createdAt: "2026-12-31T01:00:00.000Z", place, ...(confirmation ? { confirmation } : {}) };
    const message = { id: randomUUID(), role: "user", content: ALLOW_LOCKED_CHANGE, createdAt: comment.createdAt, status: "done", metadata: { comments: [comment] } };
    const { results } = await h.ops.apply({ deviceId: device.originId, publicKeyDerBase64: device.publicKeyDerBase64, role, name: role, addedAt: "" } as never,
      { ops: [{ opId: randomUUID(), kind: "message.create", conversationId: chat, message }] });
    assert.deepEqual(results.map(({ status }) => status), ["accepted"], JSON.stringify(results));
  };

  const first = await ask("two steps");
  assert.equal(await h.desktopArtifacts.answerLockedChanges([first], async () => false), false, "her finger was not given");
  await sql(h.hubDb, decisionsUpdateSql(at.artifactId, [{ id: first.decisionId, question: first.question, answer: { option: ALLOW_LOCKED_CHANGE, at: "2026-12-31T01:00:00.000Z", messageId: "m" } }]));
  assert.ok((await revise("one action", "two steps")).ok, "the server's database says so");
  assert.deepEqual(await settled(), ["Saved in one action:", "one action", true]);
  await h.desktopArtifacts.seenRestored(at);

  const second = await ask("three steps");
  assert.equal(await h.desktopArtifacts.answerLockedChanges([second], async (papers) => papers.join() === "Plan"), true);
  await send(h.desktopIdentity, "owner", second);
  assert.ok((await revise("one action", "three steps")).ok);
  assert.deepEqual(await settled(), ["Saved in three steps", "three steps", false]);
  assert.ok(!(await revise("three steps", "two steps")).ok, "once");

  const third = await ask("four steps");
  await send(phone, "phone", third, phoneConfirmed(phone, at.artifactId, { id: (await onServer()).record.locks![0].asked!.id, to: "four steps" }));
  assert.ok((await revise("three steps", "four steps")).ok);
  assert.deepEqual(await settled(), ["Saved in four steps:", "four steps", false]);
  // The phone's word is for these words alone.
  await rewrite(h.hubDb, "four steps", "five steps");
  assert.deepEqual(await settled(), ["Saved in four steps:", "four steps", true]);
});
