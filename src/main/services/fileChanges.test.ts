import assert from "node:assert/strict";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { structuredPatch } from "diff";

import { capFileChanges, FILE_CHANGE_PATCH_MAX_CHARS, textBeforeChange } from "../../shared/fileChanges";
import type { ChatMessage, ChatParticipant } from "../../shared/types";
import { PendingReplies, settleReplyFileChanges } from "./chat/turns/pendingReplies";
import { TurnFileEdits } from "./chat/turns/turnFileEdits";
import { claudeFileEdits } from "./cliAgents/claude/replies";
import { codexFileEdits } from "./cliAgents/codex/codexFileEdits";

let dir = "";
before(async () => { dir = await mkdtemp(path.join(tmpdir(), "file-changes-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

const LINES = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
const text = (lines: readonly string[]): string => `${lines.join("\n")}\n`;

/** Claude Code's Edit result for one change of a file, as its stream reports it. */
function claudeEdit(file: string, beforeText: string, afterText: string): unknown {
  const patch = structuredPatch(file, file, beforeText, afterText, undefined, undefined, { context: 3 });
  return { type: "user", message: { content: [] }, tool_use_result: { filePath: file, structuredPatch: patch.hunks, originalFile: null } };
}

test("two Claude edits of one file make one change from before the turn to its end", async () => {
  const file = path.join(dir, "two-edits.ts");
  const start = text(LINES);
  const middle = text(LINES.map((line) => (line === "line 3" ? "line three" : line)));
  const end = text(LINES.map((line) => (line === "line 3" ? "line three" : line === "line 18" ? "line eighteen" : line)));
  await writeFile(file, end);
  const edits = new TurnFileEdits();
  for (const event of [claudeEdit(file, start, middle), claudeEdit(file, middle, end)]) {
    for (const edit of claudeFileEdits(event)) edits.add(edit);
  }
  const changes = await edits.read(dir);
  assert.equal(changes?.files.length, 1);
  const [change] = changes!.files;
  assert.equal(change!.displayPath, "two-edits.ts");
  assert.equal(change!.status, "modified");
  assert.deepEqual([change!.additions, change!.deletions], [2, 2]);
  // The panel finds the file before the turn from the file now.
  assert.equal(textBeforeChange(end, change!.patch!), start);
});

test("a file Claude wrote new is added; one made and removed in the turn is not listed", async () => {
  const created = path.join(dir, "new.md");
  const gone = path.join(dir, "scratch.txt");
  await writeFile(created, "# Title\n\nBody\n");
  const edits = new TurnFileEdits();
  for (const file of [created, gone]) {
    for (const edit of claudeFileEdits({ type: "user", tool_use_result: { type: "create", filePath: file, content: "x", structuredPatch: [] } })) edits.add(edit);
  }
  const changes = await edits.read(dir);
  assert.deepEqual(changes?.files.map((file) => [file.displayPath, file.status, file.additions, file.deletions]), [["new.md", "added", 3, 0]]);
});

test("Codex add, update and delete come out as the CLI made them", async () => {
  const added = path.join(dir, "codex-added.ts");
  const updated = path.join(dir, "codex-updated.ts");
  const start = text(LINES);
  const end = text(LINES.map((line) => (line === "line 10" ? "line ten" : line)));
  await writeFile(added, "export const a = 1;\n");
  await writeFile(updated, end);
  const diff = structuredPatch("codex-updated.ts", "codex-updated.ts", start, end).hunks
    .map((hunk) => [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines].join("\n")).join("\n");
  const edits = new TurnFileEdits();
  for (const edit of codexFileEdits([
    { path: "codex-added.ts", kind: { type: "add" }, diff: "export const a = 1;\n" },
    { path: "codex-updated.ts", kind: { type: "update", move_path: null }, diff },
    { path: "codex-deleted.ts", kind: { type: "delete" }, diff: "old\ntext\n" }
  ], dir)) edits.add(edit);
  const changes = await edits.read(dir);
  assert.deepEqual(changes?.files.map((file) => [path.basename(file.path), file.status, file.additions, file.deletions]), [
    ["codex-added.ts", "added", 1, 0],
    ["codex-updated.ts", "modified", 1, 1],
    ["codex-deleted.ts", "deleted", 0, 2]
  ]);
  assert.equal(path.dirname(changes!.files[2]!.path), dir);
});

test("a file changed by something else after the edit keeps the edit's counts without a patch", async () => {
  const file = path.join(dir, "touched-after.ts");
  const start = text(LINES);
  const end = text(LINES.map((line) => (line === "line 5" ? "line five" : line)));
  // A shell command rewrote the file after the edit: the edit no longer fits it.
  await writeFile(file, "something else entirely\n");
  const edits = new TurnFileEdits();
  for (const edit of claudeFileEdits(claudeEdit(file, start, end))) edits.add(edit);
  const changes = await edits.read(dir);
  assert.equal(changes?.files[0]?.patchOmitted, "unknown");
  assert.deepEqual([changes?.files[0]?.additions, changes?.files[0]?.deletions], [1, 1]);
});

test("a file deleted after Claude edited it reads as deleted, without a patch", async () => {
  const file = path.join(dir, "edited-then-removed.ts");
  await writeFile(file, "x\n");
  const edits = new TurnFileEdits();
  for (const edit of claudeFileEdits(claudeEdit(file, "a\n", "b\n"))) edits.add(edit);
  await unlink(file);
  const changes = await edits.read(dir);
  assert.equal(changes?.files[0]?.status, "deleted");
  assert.equal(changes?.files[0]?.patch, undefined);
});

test("the panel still finds the file before the change after an edit elsewhere in it", () => {
  const start = text(LINES);
  const end = text(LINES.map((line) => (line === "line 2" ? "line two" : line)));
  const patch = structuredPatch("a", "b", start, end, undefined, undefined, { context: 3 });
  const patchText = patch.hunks.map((hunk) => [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines].join("\n")).join("\n");
  const editedLater = end.replace("line 19", "line nineteen");
  assert.equal(textBeforeChange(editedLater, patchText), start.replace("line 19", "line nineteen"));
});

test("a reply keeps patches within its size limit and the counts of the rest", () => {
  const big = "+x\n".repeat(FILE_CHANGE_PATCH_MAX_CHARS);
  const capped = capFileChanges([
    { path: "/a", displayPath: "a", status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+a\n" },
    { path: "/b", displayPath: "b", status: "modified", additions: 99, deletions: 0, patch: big }
  ]);
  assert.ok(capped?.files[0]?.patch);
  assert.equal(capped?.files[1]?.patch, undefined);
  assert.equal(capped?.files[1]?.patchOmitted, "too-large");
  assert.equal(capped?.files[1]?.additions, 99);
});

test("a failed Claude edit (no structured result) is not an edit", () => {
  assert.deepEqual(claudeFileEdits({ type: "user", tool_use_result: "Error: String to replace not found in file." }), []);
});

test("a turn that went on in another reply lists the whole turn's files on the reply that ends it", async () => {
  const shared = path.join(dir, "continued-shared.ts");
  const later = path.join(dir, "continued-later.ts");
  const start = text(LINES);
  const middle = text(LINES.map((line) => (line === "line 4" ? "line four" : line)));
  const end = text(LINES.map((line) => (line === "line 4" ? "line four" : line === "line 16" ? "line sixteen" : line)));
  await writeFile(shared, end);
  await writeFile(later, "new\n");
  // The part before the message delivered now edited the file once.
  const earlier = new TurnFileEdits();
  for (const edit of claudeFileEdits(claudeEdit(shared, start, middle))) earlier.add(edit);
  // The part after it edited it again and wrote another file.
  const own = new TurnFileEdits();
  for (const edit of claudeFileEdits(claudeEdit(shared, middle, end))) own.add(edit);
  for (const edit of claudeFileEdits({ type: "user", tool_use_result: { type: "create", filePath: later, content: "new\n", structuredPatch: [] } })) own.add(edit);
  own.continueFrom(earlier);
  const changes = await own.read(dir);
  assert.deepEqual(changes?.files.map((file) => [file.displayPath, file.status, file.additions, file.deletions]), [
    ["continued-shared.ts", "modified", 2, 2],
    ["continued-later.ts", "added", 1, 0]
  ]);
  assert.equal(textBeforeChange(end, changes!.files[0]!.patch!), start);
});

test("an ACP replace whose new text is in the file more than once is not guessed", async () => {
  const file = path.join(dir, "acp-twice.ts");
  await writeFile(file, "bar()\nother\nbar()\n");
  const edits = new TurnFileEdits();
  edits.add({ path: file, edit: { kind: "replace", oldText: "foo()", newText: "bar()" } });
  const changes = await edits.read(dir);
  assert.equal(changes?.files[0]?.patchOmitted, "unknown");
  assert.equal(changes?.files[0]?.patch, undefined);
});

test("a file edited and then moved in one turn keeps where it was", async () => {
  const from = path.join(dir, "moved-from.ts");
  const to = path.join(dir, "moved-to.ts");
  const start = text(LINES);
  const end = text(LINES.map((line) => (line === "line 8" ? "line eight" : line)));
  await writeFile(to, end);
  const edits = new TurnFileEdits();
  for (const edit of claudeFileEdits(claudeEdit(from, start, end))) edits.add(edit);
  for (const edit of codexFileEdits([{ path: from, kind: { type: "update", move_path: to }, diff: "" }], dir)) edits.add(edit);
  const changes = await edits.read(dir);
  assert.equal(changes?.files.length, 1);
  assert.equal(changes?.files[0]?.path, to);
  assert.equal(changes?.files[0]?.previousPath, from);
  assert.equal(textBeforeChange(end, changes!.files[0]!.patch!), start);
});

test("a reply whose turn goes on passes its edits to the reply that ends the turn, and a machine's reply says so", async () => {
  const first = path.join(dir, "parts-first.ts");
  const second = path.join(dir, "parts-second.ts");
  await writeFile(first, "one\n");
  await writeFile(second, "two\n");
  const replies = new PendingReplies({} as never, { debugLogs: { write: async () => undefined } } as never);
  const member = { id: "m", handle: "m", kind: "claude-code" } as ChatParticipant;
  const reply = (id: string, metadata: ChatMessage["metadata"]): ChatMessage =>
    ({ id, role: "participant", participantId: "m", content: "", status: "done", createdAt: "", metadata }) as ChatMessage;
  const create = (file: string) => ({ kind: "tool" as const, text: "", fileEdit: { path: file, edit: { kind: "create" as const } } });
  const sinkA = replies.createAgentProgressSink("run-a", undefined, member, "a");
  sinkA.emit(create(first));
  const replyA = reply("a", { turnContinues: true });
  await settleReplyFileChanges(sinkA, replyA, dir, {});
  assert.equal(replyA.metadata?.fileChanges, undefined, "no card mid-turn");
  const sinkB = replies.createAgentProgressSink("run-b", undefined, member, "b");
  sinkB.emit(create(second));
  const replyB = reply("b", {});
  await settleReplyFileChanges(sinkB, replyB, dir, { continues: ["run-a"], machine: { id: "mac-1" } });
  assert.deepEqual(replyB.metadata?.fileChanges?.files.map((file) => file.displayPath), ["parts-first.ts", "parts-second.ts"]);
  assert.deepEqual(replyB.metadata?.fileChanges?.machine, { id: "mac-1" });
  // Settled once: a second call (the turn's finally) changes nothing.
  await settleReplyFileChanges(sinkB, replyB, dir, {});
  assert.equal(replyB.metadata?.fileChanges?.files.length, 2);
});
