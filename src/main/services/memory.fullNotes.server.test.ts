import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MEMORY_BODY_MAX_BYTES, MEMORY_FULL_NOTES_KB, MEMORY_FULL_NOTES_MAX_BYTES, type MemoryFullNotesValue, type MemoryIndexValue, type MemoryNote, type MemoryOwnerListValue, type MemoryPickValue } from "../../shared/memory";
import { APP_MEMORY_READ_TOOL, APP_MEMORY_WRITE_TOOL } from "./appMcp";
import { memoryIndex } from "./memoryTools";
import { CHAT_A, CHAT_C, SemanticStub, ok, refused, setup, taylor } from "./memory/test/memoryServerFixtures";

/**
 * Notes loaded in full (loadFullContent) on the User's server: a member
 * marks a note, every session of the members who see it gets it whole
 * within MEMORY_FULL_NOTES_MAX_BYTES, the owner switches the mark in
 * Settings → Memory, and it moves with the notes to another server.
 */

test("a marked note comes whole with the list and alone on request; a change keeps the mark unless it names it; the owner switches it without a new version", async (t) => {
  const { tool, desktopLink, machineLink } = await setup(t);
  const write = async (args: Record<string, unknown>) => ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, args));
  const rule = await write({ kind: "article", title: "Never push to main", body: "Branch from main.", scope: "global", tags: ["preference"], loadFullContent: true });
  assert.equal(rule.loadFullContent, true);
  const plain = await write({ kind: "runbook", description: "Does the task; use it when the task comes up.", title: "Release the beta", body: "Steps.", scope: "project" });
  assert.equal(plain.loadFullContent, undefined);
  const project = await write({ kind: "runbook", description: "Does the task; use it when the task comes up.", title: "Run the tests", body: "npm test.", scope: "project", loadFullContent: true });

  const index = async (conversationId = CHAT_A) => ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId, participantId: taylor.id, full: true }));
  const listed = await index();
  assert.deepEqual(listed.fullNotes?.map((note) => [note.title, note.body]).sort(), [["Never push to main", "Branch from main."], ["Run the tests", "npm test."]]);
  assert.equal(listed.fullNotesMore, 0);
  // They are in the list too: the app leaves out their lines.
  assert.equal(listed.notes.length, 3);
  const alone = ok<MemoryFullNotesValue>(await desktopLink.memory({ action: "full-notes", conversationId: CHAT_A, participantId: taylor.id }));
  assert.deepEqual(alone.notes.map((note) => note.id).sort(), [rule.id, project.id].sort());
  // Only where the note is seen: another project's chat has the global one alone.
  assert.deepEqual((await index(CHAT_C)).fullNotes?.map((note) => note.id), [rule.id]);

  // A change that does not name the mark keeps it; one that does, sets it.
  const changed = await write({ noteId: rule.id, baseVersion: 1, body: "Branch from main, always." });
  assert.deepEqual([changed.version, changed.loadFullContent], [2, true]);
  const unmarked = await write({ noteId: rule.id, baseVersion: 2, loadFullContent: false });
  assert.deepEqual([unmarked.version, unmarked.loadFullContent], [3, undefined]);
  assert.deepEqual((await index()).fullNotes?.map((note) => note.id), [project.id]);
  refused(await desktopLink.memory({ action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId: randomUUID(),
    noteId: rule.id, baseVersion: 3, loadFullContent: "yes" as never }), "invalid_request");

  // The owner's switch: no new version, so a member's change on top is no conflict.
  const switched = ok<MemoryNote>(await desktopLink.memory({ action: "full-content", noteId: rule.id, loadFullContent: true }));
  assert.deepEqual([switched.version, switched.loadFullContent, switched.body], [3, true, "Branch from main, always."]);
  assert.equal((await write({ noteId: rule.id, baseVersion: 3, body: "Branch from main, every time." })).loadFullContent, true);
  assert.equal(ok<MemoryOwnerListValue>(await desktopLink.memory({ action: "list" })).notes.find((note) => note.id === rule.id)?.loadFullContent, true);
  refused(await machineLink.memory({ action: "full-content", noteId: rule.id, loadFullContent: false }), "access_denied");
  refused(await desktopLink.memory({ action: "full-content", noteId: rule.id, loadFullContent: "no" as never }), "invalid_request");
  refused(await desktopLink.memory({ action: "full-content", noteId: randomUUID(), loadFullContent: false }), "not_found");

  // The owner's copy and another server get the mark with the note.
  const exported = ok<{ notes: MemoryNote[] }>(await desktopLink.memory({ action: "export" })).notes;
  const copy = exported.find((note) => note.id === rule.id);
  assert.equal(copy?.loadFullContent, true);
  assert.equal(exported.find((note) => note.id === plain.id)?.loadFullContent, undefined);
});

test("marked notes share their bytes, the last changed first: one that does not fit is a line of the list and can be picked, a smaller one after it still comes whole; reading one changes nothing", async (t) => {
  const semantic = new SemanticStub();
  const { tool, desktopLink, clock } = await setup(t, { semantic });
  const write = async (title: string, body: string) => {
    clock.now = new Date(clock.now.getTime() + 60_000);
    return ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", description: "Does the task; use it when the task comes up.", title, body, scope: "project", loadFullContent: true }));
  };
  const big = "x".repeat(Math.floor(MEMORY_FULL_NOTES_MAX_BYTES * 0.43));
  await write("Small rule", "Short.");
  await write("Big one", big);
  await write("Big two", big);
  await write("Big three", big);
  const index = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  // Newest first: two big ones fit, the third does not, the small one after it does.
  assert.deepEqual(index.fullNotes?.map((note) => note.title), ["Big three", "Big two", "Small rule"]);
  assert.equal(index.fullNotesMore, 1);
  assert.ok(index.notes.some((note) => note.title === "Big one"));

  // Read since: the same notes come whole (no session gets one again).
  clock.now = new Date(clock.now.getTime() + 60_000);
  const bigOne = index.notes.find((note) => note.title === "Big one")!;
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: bigOne.id }));
  const again = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.deepEqual(again.fullNotes?.map((note) => note.title), ["Big three", "Big two", "Small rule"]);
  // The one that did not fit is picked for a message that needs it; one that came whole is not.
  semantic.closeness.set("Big one", 0.9).set("Big three", 0.9);
  const picked = ok<MemoryPickValue>(await desktopLink.memory({ action: "pick", conversationId: CHAT_A, participantId: taylor.id, text: "the big one" }));
  assert.deepEqual(picked.notes.map((note) => note.title), ["Big one"]);
});

test("they share 32 KB: a note of the largest body and longest title comes whole with the session's list; past the 32 KB the older one is a line of the list (the User, 2026-12-08)", async (t) => {
  const { tool, desktopLink, clock } = await setup(t);
  const write = async (args: Record<string, unknown>) => {
    clock.now = new Date(clock.now.getTime() + 60_000);
    return ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", ...(args.kind === undefined ? { description: "Does the task; use it when the task comes up." } : {}), scope: "project", loadFullContent: true, ...args }));
  };
  const listText = async () => (await memoryIndex(desktopLink, { conversationId: CHAT_A, participantId: taylor.id })).text;
  const index = async () => ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.equal(MEMORY_FULL_NOTES_KB, 32);

  // The largest body a note may have, under the longest heading: three
  // bytes a character, waiting for the repository.
  const largestBody = `${"x".repeat(MEMORY_BODY_MAX_BYTES - 3)}END`;
  const largest = await write({ title: "規".repeat(160), body: largestBody, awaitingRepository: true });
  const alone = await index();
  assert.deepEqual(alone.fullNotes?.map((note) => [note.id, note.body.length]), [[largest.id, MEMORY_BODY_MAX_BYTES]]);
  assert.equal(alone.fullNotesMore, 0);
  const text = await listText();
  assert.ok(text.includes(largestBody), "the app gives the largest note whole");
  assert.doesNotMatch(text, /did not fit/);

  // About 30 KB more, changed later: it comes first and whole, the older
  // one no longer fits beside it and is a line of the list.
  const thirtyBody = `${"y".repeat(30 * 1024 - 3)}END`;
  await write({ title: "Thirty", body: thirtyBody });
  const both = await index();
  assert.deepEqual(both.fullNotes?.map((note) => note.title), ["Thirty"]);
  assert.equal(both.fullNotesMore, 1);
  const shared = await listText();
  assert.ok(shared.includes(thirtyBody), "the 30 KB note comes whole");
  assert.ok(!shared.includes(largestBody), "the older one is not given whole");
  assert.match(shared, /- 1 more marked to load in full did not fit; it is in the list below\./);
  assert.match(shared, new RegExp(`^- \\[runbook\\] 規{160} \\(project, waits for the repository · ${largest.id.slice(0, 8)}\\)$`, "m"));
});

test("a note every session has whole is not picked for a message again", async (t) => {
  const semantic = new SemanticStub();
  const { tool, desktopLink } = await setup(t, { semantic });
  const write = async (args: Record<string, unknown>) => ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, args));
  await write({ kind: "article", title: "Never push to main", body: "Branch from main.", scope: "global", loadFullContent: true });
  await write({ kind: "runbook", description: "Does the task; use it when the task comes up.", title: "Release the beta", body: "Steps.", scope: "project" });
  semantic.closeness.set("Never push to main", 0.9).set("Release the beta", 0.6);
  const picked = ok<MemoryPickValue>(await desktopLink.memory({ action: "pick", conversationId: CHAT_A, participantId: taylor.id, text: "push the release" }));
  assert.deepEqual(picked.notes.map((note) => note.title), ["Release the beta"]);
});

test("notes moved to another server keep their mark", async (t) => {
  const { desktopLink } = await setup(t);
  const at = "2026-11-01T08:00:00.000Z";
  const note = (id: string, title: string, loadFullContent?: boolean): MemoryNote => ({
    id, kind: "article", title, body: "Body.", tags: [], scope: "global", author: "taylor", updatedBy: "taylor", version: 4,
    createdAt: at, updatedAt: at, awaitingRepository: false, ...(loadFullContent ? { loadFullContent } : {})
  });
  const marked = randomUUID();
  const plain = randomUUID();
  assert.deepEqual(ok(await desktopLink.memory({ action: "import", notes: [note(marked, "Marked", true), note(plain, "Plain")] })), { imported: 2, skipped: 0, unmatchedSupported: true, bodyMaxBytes: MEMORY_BODY_MAX_BYTES });
  const index = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.deepEqual(index.fullNotes?.map((item) => [item.id, item.version]), [[marked, 4]]);
});

test("a member whose CLI keeps many memory files still gets its list: a read too long for an address goes as POST", async (t) => {
  const { tool, desktopLink } = await setup(t);
  ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Never push to main", body: "Branch.", scope: "global", loadFullContent: true }));
  // As MemberSessions.ownCliMemoryPlaces names them: every topic file the
  // CLI's MEMORY.md links (a busy project had over 120; the address passed
  // Node's 16 KiB and the server answered 431).
  const ownCliMemory = Array.from({ length: 256 }, (_, index) =>
    `~/.claude/projects/-Users-someone-IdeaProjects-a-long-project-name/memory/topic-file-number-${index}-with-a-descriptive-name.md`);
  const listed = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true, ownCliMemory }));
  assert.deepEqual(listed.fullNotes?.map((note) => note.title), ["Never push to main"]);
  const alone = ok<MemoryFullNotesValue>(await desktopLink.memory({ action: "full-notes", conversationId: CHAT_A, participantId: taylor.id, ownCliMemory }));
  assert.deepEqual(alone.notes.map((note) => note.title), ["Never push to main"]);
});
