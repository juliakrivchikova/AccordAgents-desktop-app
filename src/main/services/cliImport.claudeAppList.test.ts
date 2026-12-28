import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ClaudeThreads } from "./cliImport/claudeThreads";
import type { CliThreadFound } from "./cliImport/types";

// Claude Code's sessions are listed as the Claude app's sidebar lists them,
// from the app's record of each; the transcript says where the session runs.
// Sessions run in a terminal or in the VS Code extension are listed besides,
// from their transcripts (2026-12-28).

const REPO = "/work/repo";
const WORKTREE = "/work/repo/.claude/worktrees/side";

interface Row {
  name: string;
  record: Record<string, unknown>;
  /** The folder its transcript records; no transcript without one. */
  cwd?: string;
  /** A copy of the transcript in another project folder, older (a hard
   *  link the app left when it moved the session). */
  olderCopyCwd?: string;
  /** What the list says of it; left out when undefined. */
  listed?: Omit<CliThreadFound, "kind" | "sessionId">;
}

const sessionId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const localId = (n: number) => `local_10000000-0000-4000-8000-00000000000${n}`;
const at = (hour: number) => Date.parse(`2026-11-26T${String(hour).padStart(2, "0")}:00:00.000Z`);
const record = (n: number, fields: Record<string, unknown>) => ({
  sessionId: localId(n), cliSessionId: sessionId(n), cwd: REPO, originCwd: REPO, isArchived: false, createdAt: at(1), lastActivityAt: at(n + 1), ...fields
});

const rows: Row[] = [
  { name: "a session: the app's title, the folder its transcript records, its last activity", record: record(1, { title: "Build fix" }), cwd: REPO, listed: { folder: REPO, title: "Build fix", updatedAt: "2026-11-26T02:00:00.000Z" } },
  { name: "an archived session is left out", record: record(2, { title: "Old work", isArchived: true }), cwd: REPO },
  {
    name: "a session in a worktree: listed under the repository the app files it under, from its newest transcript",
    record: record(3, { title: "Side work", cwd: WORKTREE }),
    cwd: WORKTREE,
    olderCopyCwd: "/work/old-place",
    listed: { folder: WORKTREE, project: REPO, title: "Side work", updatedAt: "2026-11-26T04:00:00.000Z" }
  },
  {
    name: "a side session: under the session it was started from",
    record: record(4, { title: "Check the tests", spawnedFrom: { sessionId: localId(1), taskId: "task_1", title: "Check the tests" } }),
    cwd: REPO,
    listed: { folder: REPO, title: "Check the tests", updatedAt: "2026-11-26T05:00:00.000Z", parentSessionId: sessionId(1) }
  },
  {
    name: "a side session of an archived one: no parent",
    record: record(5, { title: "Follow-up", spawnedFrom: { sessionId: localId(2), taskId: "task_2", title: "Follow-up" } }),
    cwd: REPO,
    listed: { folder: REPO, title: "Follow-up", updatedAt: "2026-11-26T06:00:00.000Z" }
  },
  { name: "a session whose transcript is gone is left out", record: record(6, { title: "Lost" }) }
];

/** A transcript's head as Claude Code 2.1.329 writes it in the Claude app. */
function transcript(id: string, cwd: string): string {
  return [
    { type: "queue-operation", operation: "enqueue", timestamp: "2026-11-26T01:00:00.000Z", sessionId: id },
    { parentUuid: null, isSidechain: false, type: "user", message: { role: "user", content: "Fix the build" }, uuid: randomUUID(), timestamp: "2026-11-26T01:00:00.020Z", userType: "external", entrypoint: "claude-desktop", cwd, sessionId: id, version: "2.1.329", gitBranch: "beta" }
  ].map((line) => `${JSON.stringify(line)}\n`).join("");
}

async function writeTranscript(configDir: string, id: string, cwd: string): Promise<string> {
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  await writeFile(file, transcript(id, cwd));
  return file;
}

for (const packaged of [false, true]) test(`Claude Code: the sessions the Claude app lists, mapped from its records${packaged ? " (packaged Windows app)" : ""}`, async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "aa-claude-app-list-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const configDir = path.join(scratch, "claude");
  const appDataDir = path.join(scratch, "app-data");
  const localAppDataDir = path.join(scratch, "local-app-data");
  const records = path.join(packaged ? path.join(localAppDataDir, "Claude-Data", "claude_pzs8sxrjxfjjc") : path.join(appDataDir, "Claude"),
    "claude-code-sessions", randomUUID(), randomUUID());
  await mkdir(records, { recursive: true });
  await writeFile(path.join(records, "account-plugins-sent.json"), "{}");
  for (const row of rows) {
    await writeFile(path.join(records, `${String(row.record.sessionId)}.json`), JSON.stringify(row.record));
    const id = String(row.record.cliSessionId);
    if (row.cwd) await writeTranscript(configDir, id, row.cwd);
    if (row.olderCopyCwd) {
      const older = await writeTranscript(configDir, id, row.olderCopyCwd);
      await utimes(older, new Date(at(0)), new Date(at(0)));
    }
  }
  const threads = await new ClaudeThreads(() => ({ CLAUDE_CONFIG_DIR: configDir }), appDataDir, localAppDataDir).list();
  const byId = new Map(threads.map((thread) => [thread.sessionId, thread]));
  for (const row of rows) {
    const expected = row.listed ? { kind: "claude-code", sessionId: row.record.cliSessionId, ...row.listed } : undefined;
    assert.deepEqual(byId.get(String(row.record.cliSessionId)), expected, row.name);
  }
  assert.equal(threads.length, rows.filter((row) => row.listed).length);
});

test("Claude Code: a session the app moved is listed and imported in the app's folder, by the app's title", async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "aa-claude-app-moved-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const configDir = path.join(scratch, "claude");
  const appDataDir = path.join(scratch, "app-data");
  const records = path.join(appDataDir, "Claude", "claude-code-sessions", randomUUID(), randomUUID());
  await mkdir(records, { recursive: true });
  const moved = "/work/new-place";
  await writeFile(path.join(records, `${localId(7)}.json`), JSON.stringify(record(7, { title: "Moved work", cwd: moved, originCwd: moved })));
  // The app links the transcript into the new folder's project; its lines
  // still name the folder it started in.
  const folder = path.join(configDir, "projects", moved.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, `${sessionId(7)}.jsonl`), transcript(sessionId(7), "/work/old-place"));
  const reader = new ClaudeThreads(() => ({ CLAUDE_CONFIG_DIR: configDir }), appDataDir);
  const [listed] = await reader.list();
  assert.deepEqual({ folder: listed?.folder, title: listed?.title }, { folder: moved, title: "Moved work" });
  const history = await reader.readHistory(sessionId(7));
  assert.deepEqual({ folder: history.folder, title: history.title }, { folder: moved, title: "Moved work" }, "the chat goes on where the app runs it");
});

/** A session the Claude app has no record of, as its CLI wrote it. */
async function writeSession(configDir: string, id: string, folder: string, lines: Array<Record<string, unknown>>, at: string): Promise<void> {
  const dir = path.join(configDir, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  await utimes(file, new Date(at), new Date(at));
}

const opening = (entrypoint: string | undefined, cwd: string, content = "Fix the build") => [
  { type: "worktree-state", worktreeSession: { cwd: "/elsewhere" } },
  { type: "user", isSidechain: false, message: { role: "user", content }, uuid: randomUUID(), timestamp: "2026-12-28T08:00:00.000Z", cwd, ...(entrypoint ? { entrypoint } : {}) }
];
const reply = { type: "assistant", message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Done" }] }, uuid: randomUUID(), timestamp: "2026-12-28T08:01:00.000Z", cwd: REPO, entrypoint: "sdk-cli" };

for (const app of ["never ran a session", "keeps other sessions"] as const) test(`Claude Code: terminal and VS Code sessions are listed when the Claude app ${app}`, async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "aa-claude-terminal-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const configDir = path.join(scratch, "claude");
  const appDataDir = path.join(scratch, "app-data");
  const time = "2026-12-28T08:01:00.000Z";
  await writeSession(configDir, sessionId(1), REPO, [...opening("cli", REPO), reply], time);
  await writeSession(configDir, sessionId(2), REPO, [...opening("claude-vscode", REPO), reply, { type: "custom-title", customTitle: "Editor work", sessionId: sessionId(2) }], time);
  await writeSession(configDir, sessionId(0), REPO, [...opening("cli", REPO), reply, { type: "custom-title", customTitle: "Went on in a chat", sessionId: sessionId(0) }, { type: "custom-title", customTitle: "main-671e434b", sessionId: sessionId(0) }], time);
  await writeSession(configDir, sessionId(3), REPO, [...opening("sdk-cli", REPO), reply], time);
  await writeSession(configDir, sessionId(4), REPO, [...opening("claude-desktop", REPO), reply], time);
  await writeSession(configDir, sessionId(5), REPO, opening("cli", REPO, "<command-name>/login</command-name>\n<command-args></command-args>"), time);
  await writeSession(configDir, sessionId(6), REPO, [...opening(undefined, REPO), reply], time);
  await writeSession(configDir, sessionId(7), REPO, [...opening("cli", REPO), reply], time);
  await writeSession(configDir, sessionId(8), REPO, [...opening("cli", REPO), { ...reply, message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "Not logged in" }] } }], time);
  await writeSession(configDir, sessionId(9), WORKTREE, [...opening("cli", WORKTREE), reply], time);
  if (app === "keeps other sessions") {
    const records = path.join(appDataDir, "Claude", "claude-code-sessions", randomUUID(), randomUUID());
    await mkdir(records, { recursive: true });
    await writeFile(path.join(records, `${localId(7)}.json`), JSON.stringify(record(7, { title: "Archived in the app", isArchived: true })));
  }
  const threads = await new ClaudeThreads(() => ({ CLAUDE_CONFIG_DIR: configDir }), appDataDir).list();
  const thread = (n: number, title: string) => ({ kind: "claude-code", sessionId: sessionId(n), folder: REPO, title, updatedAt: time });
  assert.deepEqual(threads.sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [
    thread(0, "Went on in a chat"),
    thread(1, "Fix the build"),
    thread(2, "Editor work"),
    ...(app === "never ran a session" ? [thread(7, "Fix the build")] : []),
    { ...thread(9, "Fix the build"), folder: WORKTREE, project: REPO }
  ], "not one an SDK ran, one the app dropped, one only signed in or refused, one that does not say what ran it, or one archived in the app");
});

test("Claude Code: with no threads at all, the list says so", async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "aa-claude-none-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const list = () => new ClaudeThreads(() => ({ CLAUDE_CONFIG_DIR: scratch }), path.join(scratch, "app-data")).list();
  await assert.rejects(list(), { message: "Claude Code keeps no sessions on this computer" });
  await mkdir(path.join(scratch, "projects"));
  await assert.rejects(list(), { message: "Claude Code has no threads to import on this computer" });
});

test("Claude Code: a record live in one account wins over its archived copy; once the app drops it, the session is a terminal one", async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "aa-claude-copies-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const appSessions = path.join(scratch, "Claude", "claude-code-sessions");
  await writeSession(scratch, sessionId(1), REPO, [...opening("cli", REPO), reply], "2026-12-28T08:01:00.000Z");
  for (const [account, isArchived] of [["a", true], ["b", false], ["c", true]] as const) {
    await mkdir(path.join(appSessions, account, "org"), { recursive: true });
    await writeFile(path.join(appSessions, account, "org", `${localId(1)}.json`), JSON.stringify(record(1, { title: "In the app", cwd: "/work/moved", originCwd: "/work/moved", isArchived })));
  }
  const reader = new ClaudeThreads(() => ({ CLAUDE_CONFIG_DIR: scratch }), scratch);
  assert.deepEqual((await reader.list()).map(({ title, folder }) => ({ title, folder })), [{ title: "In the app", folder: "/work/moved" }]);
  await rm(appSessions, { recursive: true });
  assert.deepEqual((await reader.list()).map(({ title, folder }) => ({ title, folder })), [{ title: "Fix the build", folder: REPO }]);
  const history = await reader.readHistory(sessionId(1));
  assert.deepEqual({ folder: history.folder, title: history.title }, { folder: REPO, title: "Fix the build" }, "imported as the list shows it now");
});

test("Claude Code: terminal sessions are listed when the app's records cannot be read; with none, why is said", async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "aa-claude-unreadable-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  // A file where the folder should be: read as ENOTDIR on every platform.
  await mkdir(path.join(scratch, "Claude"));
  await writeFile(path.join(scratch, "Claude", "claude-code-sessions"), "");
  const list = () => new ClaudeThreads(() => ({ CLAUDE_CONFIG_DIR: scratch }), scratch).list();
  await mkdir(path.join(scratch, "projects"));
  await assert.rejects(list(), { message: "The Claude app's threads could not be read" });
  await writeSession(scratch, sessionId(1), REPO, [...opening("cli", REPO), reply], "2026-12-28T08:01:00.000Z");
  assert.deepEqual((await list()).map((thread) => thread.sessionId), [sessionId(1)]);
});
