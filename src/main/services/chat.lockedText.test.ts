import assert from "node:assert/strict";
import test from "node:test";
import { openAgreedText } from "../desktopApp/agreedTextFile";
import { documentWords } from "../../shared/documentWords";
import { ALLOW_LOCKED_CHANGE } from "../../shared/lockedChangeWords";
import type { ArtifactReadResult, ArtifactResult, ChangedPiece, DecisionPlace, PublishedArtifactReadResult } from "../../shared/types";
import { APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "./appMcp";
import { phoneConfirmed } from "./artifacts/test/phoneConfirmed";
import type { ArtifactServerLink } from "./artifactClient";
import { answeredSql } from "./artifacts/test/artifactFixtures";
import { LOCKED_CHAT as chat, LOCKED_CONTENT as CONTENT, lockedDocument, rewrite, sql } from "./chat/test/lockedTextFixtures";
import { published, until } from "./chat/test/serverArtifactsFixtures";
import { HubHttpError } from "./hubClient";
import { UserLocks } from "./userLocks";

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
    insert into artifact_revisions(version_event_id, artifact_id, original_version, base_version_event_id, content_hash, content, author, created_at)
      select 'outside', artifact_id, 2, version_event_id, '9d0b6b1c', replace(content, 'one action', 'two action'), 'taylor', created_at from artifact_revisions where artifact_id = '${at.artifactId}';
    insert into artifact_version_projection values ('${at.artifactId}', 2, 'outside');
    update artifacts set head_version = 2, locks_json = null where id = '${at.artifactId}';`);
  await h.desktopArtifacts.checkLockedText();
  const now = await onServer();
  assert.equal(now.record.headVersion, 1);
  assert.equal(now.revision.content, CONTENT);
  assert.deepEqual(now.record.locks?.map(({ passage }) => passage.quote), ["one action"]);
  assert.deepEqual(undoneIn(await read()), undone);
  // The rules take the next text as ever.
  assert.ok((await h.desktopTool("taylor", chat, APP_ARTIFACT_REVISE_TOOL, { ...at, baseVersion: 1, content: `${CONTENT} More.` }) as ArtifactResult<unknown>).ok);
  assert.deepEqual([(await read()).summary.headVersion, (await read()).summary.paper?.status], [2, "draft"]);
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

test("the file with the agreed text taken away or replaced around the app: the server's word is taken for it, and the User is told", async (t) => {
  const { h, lock, file, onServer, restart } = await lockedDocument(t);
  file.text = undefined;
  const app = restart();
  await app.check();
  assert.deepEqual((await app.read()).summary.restored, { ...(await app.read()).summary.restored, version: 1, changes: [], unverified: true });
  await app.seen();
  await rewrite(h.desktopDb, "one action", "two action");
  assert.deepEqual(undoneIn(await app.read()), undone, "guarded again");
  await app.seen();

  await rewrite(h.desktopDb, "one action", "two action");
  file.text = JSON.stringify({ agreed: [] });
  const again = restart();
  await again.check();
  const after = await until(again.read, ({ version }) => version.content === CONTENT);
  assert.deepEqual(undoneIn(after), undone);
  assert.equal(after.summary.restored?.unverified, true, "which of the two is right the app cannot tell");
  assert.equal((await onServer()).revision.content, CONTENT);
  assert.ok(file.text!.includes(lock.id));
});

test("without the file, a paper the server has not got yet stays here", async (t) => {
  const { h, file, restart } = await lockedDocument(t);
  file.text = undefined;
  await sql(h.hubDb, "delete from artifact_version_projection; delete from artifact_revisions; delete from artifacts;");
  const app = restart();
  await app.check();
  assert.equal((await app.read()).version.content, CONTENT);
});

test("an older file put back in its place does not make another program's text the agreed one", async (t) => {
  const { h, at, file, lock, onServer, restart } = await lockedDocument(t);
  file.text = JSON.stringify({ agreed: [], undone: [], allowed: [], released: [], lost: [] });
  await sql(h.desktopDb, "update artifacts set name = 'Other';");
  const app = restart();
  await app.check();
  const { summary, locks } = await app.read();
  assert.deepEqual([summary.name, summary.restored?.unverified, locks], ["Plan", true, [lock]], "the server's word");
  assert.equal((await onServer()).record.name, "Plan");
  // One the server has no lock on is not put back there from this copy.
  await sql(h.hubDb, `update artifacts set locks_json = null where id = '${at.artifactId}';`);
  file.text = undefined;
  const again = restart();
  await again.check();
  assert.equal((await onServer()).record.locks, undefined);
  assert.equal((await again.read()).locks, undefined);
});

test("while the file with the agreed text cannot be read nothing is taken for agreed or written over it", async (t) => {
  const { h, lock, file, restart } = await lockedDocument(t);
  const kept = file.text;
  await rewrite(h.desktopDb, "one action", "two action");
  file.unread = true;
  const app = restart();
  await app.check();
  await app.read().catch(() => undefined);
  assert.equal(file.text, kept);
  file.unread = false;
  const after = await app.read();
  assert.equal(after.version.content, CONTENT);
  assert.deepEqual(undoneIn(after), undone);
  assert.deepEqual(after.locks?.map(({ id }) => id), [lock.id]);
});

test("a lock taken off without an answer of the server: its text is guarded until the server tells", async (t) => {
  const { h, at, lock, read, onServer } = await lockedDocument(t, 3_000);
  const { link } = h.desktopArtifacts as unknown as { link: ArtifactServerLink };
  await h.stopHub();
  const offline = await h.desktopArtifacts.unlock("user", { ...at, lockId: lock.id });
  assert.equal(offline.ok ? "taken off" : offline.error.code, "server_unavailable");
  for (const db of [h.desktopDb, h.hubDb]) await rewrite(db, "one action", "two action");
  assert.equal((await read()).version.content, CONTENT);
  await h.startHub();
  await until(async () => { await h.desktopArtifacts.checkLockedText(); return onServer(); }, ({ revision }) => revision.content === CONTENT);
  const back = await read();
  assert.deepEqual(undoneIn(back), undone);
  assert.deepEqual(back.locks, [lock]);
  assert.deepEqual((await onServer()).record.locks, [lock]);
  await h.desktopArtifacts.seenRestored(at);

  // Taken off the copy by another program while the User's own word had no answer.
  const write = link.write.bind(link);
  link.write = async () => { throw new Error("The database is busy."); };
  await assert.rejects(h.desktopArtifacts.unlock("user", { ...at, lockId: lock.id }));
  link.write = write;
  await sql(h.desktopDb, "update artifacts set locks_json = null;");
  const put = await until(async () => { await h.desktopArtifacts.checkLockedText(); return read(); }, ({ locks }) => Boolean(locks));
  assert.deepEqual(put.summary.restored?.changes, [{ lockId: lock.id, pieces: [] }]);
  await h.desktopArtifacts.seenRestored(at);

  link.write = async (op, waitMs) => { await write(op, waitMs); return { status: "unconfirmed", reason: "The answer was lost." }; };
  assert.ok(!(await h.desktopArtifacts.unlock("user", { ...at, lockId: lock.id })).ok);
  link.write = write;
  await h.desktopArtifacts.checkLockedText();
  const off = await until(read, ({ locks }) => !locks);
  assert.equal(off.summary.restored, undefined);
  assert.equal((await onServer()).record.locks, undefined);
});

test("a part of locked text taken off without an answer: the rest is guarded all the while, after a restart too", async (t) => {
  const { h, at, lock, read, onServer, restart } = await lockedDocument(t);
  const { link } = h.desktopArtifacts as unknown as { link: ArtifactServerLink };
  const from = documentWords(CONTENT).text.indexOf("action");
  const part = { ...at, versionEventId: (await read()).version.versionEventId, from, to: from + "action".length };
  const write = link.write.bind(link);
  link.write = async (op, waitMs) => { await write(op, waitMs); return { status: "unconfirmed", reason: "The answer was lost." }; };
  assert.ok(!(await h.desktopArtifacts.unlock("user", part)).ok);
  link.write = write;
  // The lock that was left is taken off around the app, before the computer heard of it.
  for (const db of [h.desktopDb, h.hubDb]) await sql(db, "update artifacts set locks_json = null;");
  const after = restart();
  const back = await until(async () => { await after.check(); return after.read(); }, ({ locks }) => Boolean(locks));
  assert.deepEqual(back.locks?.map(({ passage }) => passage.quote), ["one"]);
  assert.deepEqual((await onServer()).record.locks?.map(({ passage }) => passage.quote), ["one"]);
  assert.ok(!back.locks?.some(({ id }) => id === lock.id));
});

test("what ⌘Z brings back is guarded as before, and nothing of it reads as a change around the app", async (t) => {
  const { h, at, lock, read, onServer } = await lockedDocument(t);
  const locks = new UserLocks({ artifacts: () => h.desktopArtifacts, confirm: async () => ({ confirmed: true }) });
  const piece = async (words: string) => {
    const { version } = await read();
    const from = documentWords(version.content).text.indexOf(words);
    return { ...at, versionEventId: version.versionEventId, from, to: from + words.length };
  };
  const quotesOf = (held: { locks?: readonly { passage: { quote: string } }[] }) => held.locks?.map(({ passage }) => passage.quote);
  const guarded = async (): Promise<void> => {
    await h.desktopArtifacts.checkLockedText();
    assert.deepEqual([(await read()).locks, (await read()).summary.restored, (await onServer()).record.locks], [[lock], undefined, [lock]]);
    for (const db of [h.desktopDb, h.hubDb]) await sql(db, "update artifacts set locks_json = null;");
    await h.desktopArtifacts.checkLockedText();
    assert.deepEqual(quotesOf(await until(read, (current) => Boolean(current.locks))), ["one action"]);
    await h.desktopArtifacts.seenRestored(at);
  };
  assert.deepEqual(quotesOf(published(await locks.unlock(await piece("action")))), ["one"]);
  published(await locks.undo({ ...at, lockId: lock.id }));
  await guarded();
  const wide = published(await locks.lock(await piece("action: messages")));
  assert.deepEqual(quotesOf(wide), ["one action: messages"]);
  published(await locks.undo({ ...at, lockId: wide.locks![0].id }));
  await guarded();
});

test("text unlocked in two goes before this copy shows the first, and while the agreed text cannot be read, stays unlocked", async (t) => {
  const { h, at, read, onServer, file, restart } = await lockedDocument(t);
  const { link } = h.desktopArtifacts as unknown as { link: ArtifactServerLink };
  const { text } = documentWords(CONTENT);
  const { versionEventId } = (await read()).version;
  const on = (words: string) => ({ versionEventId, from: text.indexOf(words), to: text.indexOf(words) + words.length });
  const quotes = (locks: Array<{ passage: { quote: string } }> | undefined) => locks?.map(({ passage }) => passage.quote);
  assert.deepEqual(quotes(published(await h.desktopArtifacts.lock("user", { ...at, ...on("Saved in one action") })).locks), ["Saved in one action"]);
  const [artifact, applied, write] = [link.artifact.bind(link), link.applied.bind(link), link.write.bind(link)];
  let catchUp = (): void => undefined;
  const behind = new Promise<void>((resolve) => { catchUp = resolve; });
  // The server kept no answer of its own, and its changes come late.
  Object.assign(link, { applied: async () => false, artifact: async (id: string) => { await behind; return artifact(id); },
    write: async (...args: Parameters<typeof write>) => ({ ...await write(...args), artifact: undefined }) });
  for (const words of ["Saved", "action"]) assert.ok((await h.desktopArtifacts.unlock("user", { ...at, ...on(words) })).ok);
  Object.assign(link, { artifact, applied, write });
  catchUp();
  const now = await until(read, ({ locks }) => quotes(locks)?.[0] === "in one");
  assert.equal(now.summary.restored, undefined);

  file.unread = true;
  const after = restart();
  assert.ok((await after.unlock(on("in"))).ok);
  file.unread = false;
  await after.check();
  const last = await after.read();
  assert.deepEqual([quotes(last.locks), last.summary.restored, quotes((await onServer()).record.locks)], [["one"], undefined, ["one"]]);
});

test("unlocked in two goes at once, the copy shows the first before the second: nothing is put back", async (t) => {
  const { h, at, read, onServer } = await lockedDocument(t);
  const { text } = documentWords(CONTENT);
  const { versionEventId } = (await read()).version;
  const on = (words: string) => ({ ...at, versionEventId, from: text.indexOf(words), to: text.indexOf(words) + words.length });
  assert.ok((await h.desktopArtifacts.lock("user", on("Saved in one action"))).ok);
  const answers = await Promise.all([h.desktopArtifacts.unlock("user", on("Saved")), h.desktopArtifacts.unlock("user", on("in one action"))]);
  assert.deepEqual(answers.map(({ ok }) => ok), [true, true]);
  await h.desktopArtifacts.checkLockedText();
  const now = await until(read, ({ locks }) => !locks);
  assert.deepEqual([now.summary.restored, (await onServer()).record.locks], [undefined, undefined]);
});

test("the file with the agreed text counts only as this app sealed it", () => {
  const sealer = (key: string, available = true) => ({
    available: () => available, seal: (text: string) => `${key}:${text}`,
    open: (sealed: string) => { if (!available || !sealed.startsWith(`${key}:`)) throw new Error("not mine"); return sealed.slice(key.length + 1); }
  });
  assert.equal(openAgreedText("sealed:mine:text", sealer("mine")), "text");
  assert.equal(openAgreedText("text", sealer("mine")), undefined, "written by another program");
  assert.equal(openAgreedText("sealed:other:text", sealer("mine")), undefined);
  assert.throws(() => openAgreedText("sealed:mine:text", sealer("mine", false)));
  assert.equal(openAgreedText("text", sealer("mine", false)), "text", "no secret store on this computer");
});

test("a change the User allowed here or on her phone stays, once; one allowed in the database alone is undone", async (t) => {
  const { h, at, lock, read, onServer, phone, answer, revise: change } = await lockedDocument(t);
  /** @drew asks from the machine, as a program of before requests about pieces; the place of the User's answer, as her card gives it. */
  const ask = async (newText: string): Promise<DecisionPlace> => {
    const asked = await h.machineTool("drew", chat, APP_ARTIFACT_REQUEST_CHANGE_TOOL, { ...at, lockedTextId: lock.id, newText }) as ArtifactResult<{ lockedTextRequests: { requestId: string }[] }>;
    assert.ok(asked.ok);
    const [{ requestId, ...request }] = asked.value.lockedTextRequests;
    assert.ok(requestId);
    assert.deepEqual(request, { lockedTextId: lock.id, newText, askedBy: "drew", state: "open" });
    const [{ id, question }] = (await until(read, ({ locks }) => locks?.[0].asked?.to === newText)).decisions!;
    return { kind: "decision", artifactId: at.artifactId, name: "Plan", version: 1, decisionId: id, question, option: { label: ALLOW_LOCKED_CHANGE }, wording: newText };
  };
  const revise = async (from: string, to: string) => {
    return change({ content: (await onServer()).revision.content.replace(from, to) });
  };
  const settled = async () => {
    await h.desktopArtifacts.checkLockedText();
    const [now, server] = [await read(), await onServer()];
    assert.equal(server.revision.content, now.version.content);
    return [now.version.content.slice(0, 20), now.locks?.[0].passage.quote, Boolean(now.summary.restored)];
  };
  const first = await ask("two steps");
  assert.equal(await h.desktopArtifacts.answerLockedChanges([first], async () => false), false, "her finger was not given");
  await sql(h.hubDb, answeredSql(at.artifactId, [{ id: first.decisionId, question: first.question, answer: { option: ALLOW_LOCKED_CHANGE, at: "2026-12-31T01:00:00.000Z", messageId: "m" } }]));
  assert.ok((await revise("one action", "two steps")).ok, "the server's database says so");
  assert.deepEqual(await settled(), ["Saved in one action:", "one action", true]);
  await h.desktopArtifacts.seenRestored(at);

  const second = await ask("three steps");
  assert.equal(await h.desktopArtifacts.answerLockedChanges([second], async (papers) => papers.join() === "Plan"), true);
  await answer(h.desktopIdentity, "owner", [{ place: second }]);
  assert.ok((await revise("one action", "three steps")).ok);
  assert.deepEqual(await settled(), ["Saved in three steps", "three steps", false]);
  assert.ok(!(await revise("three steps", "two steps")).ok, "once");

  const third = await ask("four steps");
  await answer(phone, "phone", [{ place: third, confirmation: phoneConfirmed(phone, at.artifactId, { id: (await onServer()).record.locks![0].asked!.id, to: "four steps" }) }]);
  assert.ok((await revise("three steps", "four steps")).ok);
  assert.deepEqual(await settled(), ["Saved in four steps:", "four steps", false]);
  // The phone's word is for these words alone.
  await rewrite(h.hubDb, "four steps", "five steps");
  assert.deepEqual(await settled(), ["Saved in four steps:", "four steps", true]);
});

test("a paper that cannot be checked, here or on the server, holds up the check of no other", async (t) => {
  const { h, at } = await lockedDocument(t);
  const second = published(await h.desktopTool("taylor", chat, APP_ARTIFACT_CREATE_TOOL, { name: "Second", content: CONTENT }));
  const other = { conversationId: chat, artifactId: second.summary.id };
  const from = CONTENT.indexOf("one action");
  const { locks } = published(await h.desktopArtifacts.lock("user", { ...other, versionEventId: second.version.versionEventId, from, to: from + "one action".length }));
  assert.equal(locks?.length, 1);
  await h.desktopArtifacts.checkLockedText();
  const { link, guard } = h.desktopArtifacts as unknown as { link: ArtifactServerLink; guard: { deps: { store: { restoreVersion: (asked: { artifactId: string }, now: string) => Promise<unknown> } } } };
  const onServer = async ({ artifactId }: { artifactId: string }) => (await h.ops.artifacts.store.heldHeads([])).find(({ record }) => record.id === artifactId)!.revision;
  const [{ store }, artifact] = [guard.deps, link.artifact.bind(link)];
  const restore = store.restoreVersion.bind(store);
  link.artifact = async (id) => { if (id === at.artifactId) throw new HubHttpError(500, "It cannot be read."); return artifact(id); };
  store.restoreVersion = async (asked, now) => { if (asked.artifactId === at.artifactId) throw new Error("It cannot be written."); return restore(asked, now); };
  for (const db of [h.desktopDb, h.hubDb]) await rewrite(db, "one action", "two action");
  await h.desktopArtifacts.checkLockedText();
  const here = await h.desktopArtifacts.read("user", other).then(published, ({ message }: Error) => ({ version: { content: message } }));
  assert.deepEqual([(await onServer(other)).content, here.version.content, (await onServer(at)).content === CONTENT], [CONTENT, CONTENT, false]);
  Object.assign(link, { artifact });
  await h.desktopArtifacts.checkLockedText();
  const now = await onServer(at);
  assert.equal(now.content, CONTENT);
  // What she reads here is another text, which cannot be put right: no piece of it is unlocked by where it stands.
  await rewrite(h.desktopDb, "one action", "two action");
  const piece = { versionEventId: now.versionEventId, from, to: from + 3 };
  assert.equal(await h.desktopArtifacts.unlock("user", { ...at, ...piece }).then(({ ok }) => ok, () => false), false);
  store.restoreVersion = restore;
});
