import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { HubDevice } from "../../shared/hubProtocol";
import type { HubMemoryRequest, MemoryNote, MemoryOwnerListValue, MemoryResult } from "../../shared/memory";
import { HubMemory } from "../../hub/hubMemory";
import { CliMemorySync } from "./cliMemorySync";
import { projectsOfChats } from "./cliMemorySync/projects";
import { StorageService } from "./storage";

const owner: HubDevice = { deviceId: "owner-1", publicKeyDerBase64: "", role: "owner", name: "Mac", addedAt: "2026-12-24T00:00:00.000Z" };

async function put(file: string, name: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `---\nname: ${name}\ntype: reference\n---\nText of ${name}.\n`);
}

test("a linked memory folder is read only while it leads where the User allowed it to, and never through a link inside it", async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "accord-linked-memory-")));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  const storage = new StorageService({ dbPath: path.join(dir, "local.sqlite3") });
  await Promise.all([hubStorage.init(), storage.init()]);
  await hubStorage.hub().setOwner(owner);
  const hub = new HubMemory(hubStorage);
  let down = false;
  const ask = async <T>(request: HubMemoryRequest): Promise<MemoryResult<T>> => down
    ? { ok: false, error: { code: "server_unavailable", message: "Your server did not answer." } }
    : await hub.handle(owner, request) as MemoryResult<T>;
  const home = path.join(dir, "home");
  /** The sync as the app builds it (a new one plays a restart of the app). */
  const start = () => new CliMemorySync({
    access: () => ({ memory: ask }), serverId: async () => "hub-1", database: () => storage.sqlExecutor(),
    env: async () => ({}), projects: async () => projectsOfChats(["/work/tool"]), homeOverride: home, log: () => undefined
  });
  const listedNotes = async () => {
    const list = await ask<MemoryOwnerListValue>({ action: "list" });
    assert.ok(list.ok);
    return list.value.notes.map((note) => note.title).sort();
  };
  const notes = async (sync: CliMemorySync) => {
    await sync.syncNow();
    return listedNotes();
  };

  const link = path.join(home, ".claude", "projects", "-work-tool", "memory");
  const target = path.join(dir, "kept", "tool");
  const elsewhere = path.join(dir, "elsewhere");
  await put(path.join(target, "one.md"), "One");
  await writeFile(path.join(target, "MEMORY.md"), "- [One](one.md)\n");
  await put(path.join(elsewhere, "private.md"), "Private");
  await symlink(path.join(elsewhere, "private.md"), path.join(target, "inside.md"));
  await mkdir(path.dirname(link), { recursive: true });
  await symlink(target, link);
  // Neither leads to a folder: not offered to the User.
  for (const [folder, to] of [["-work-gone", path.join(dir, "gone")], ["-work-file", path.join(target, "one.md")]]) {
    await mkdir(path.join(home, ".claude", "projects", folder), { recursive: true });
    await symlink(to, path.join(home, ".claude", "projects", folder, "memory"));
  }

  const first = start();
  assert.deepEqual(await notes(first), []);
  const shown = { link, target, folder: "-work-tool", projectPath: "/work/tool" };
  assert.deepEqual(await first.linkedFolders(), [{ ...shown, allowed: false }]);
  await assert.rejects(first.setLinkedFolderAllowed({ link, target: elsewhere, allowed: true }), "not what the User saw");
  await assert.rejects(first.setLinkedFolderAllowed({ link: target, target, allowed: true }), "not a link of the CLI's");
  assert.deepEqual(await notes(first), []);

  // What the member's own CLI has already is looked up behind the same consent.
  const ownPlaces = () => first.ownMemoryPlaces("claude-code", "/work/tool");
  assert.deepEqual(await ownPlaces(), []);
  assert.deepEqual(await first.setLinkedFolderAllowed({ link, target, allowed: true }), [{ ...shown, allowed: true }]);
  assert.deepEqual(await ownPlaces(), ["~/.claude/projects/-work-tool/memory/one.md"]);
  assert.deepEqual(await listedNotes(), ["One"], "there as soon as it is allowed");
  assert.deepEqual(await notes(first), ["One"], "its notes, not the file linked inside it");
  const listed = await ask<MemoryOwnerListValue>({ action: "list" });
  assert.ok(listed.ok);
  const one = await ask<MemoryNote>({ action: "owner-read", noteId: listed.value.notes[0].id });
  assert.ok(one.ok);
  assert.equal(one.value.source, "Claude Code memory: ~/.claude/projects/-work-tool/memory/one.md on Mac");
  assert.equal(one.value.projectPath, "/work/tool");

  // Still allowed after a restart; pointed elsewhere, it is not.
  const second = start();
  await put(path.join(target, "two.md"), "Two");
  assert.deepEqual(await notes(second), ["One", "Two"]);
  await unlink(link);
  await symlink(elsewhere, link);
  assert.deepEqual(await notes(second), ["One", "Two"]);
  assert.deepEqual(await second.linkedFolders(), [{ ...shown, target: elsewhere, allowed: false }]);

  // The allowed folder itself became a link elsewhere: the same.
  await unlink(link);
  await symlink(target, link);
  await rm(target, { recursive: true });
  await symlink(elsewhere, target);
  assert.deepEqual(await notes(second), ["One", "Two"]);

  // Switched off, nothing more is read and what was sent stays.
  await unlink(target);
  await put(path.join(target, "three.md"), "Three");
  await second.setLinkedFolderAllowed({ link, target, allowed: false });
  assert.deepEqual(await notes(second), ["One", "Two"]);
  assert.deepEqual(await notes(start()), ["One", "Two"]);

  // Allowed while the sync waits after a failure of the server: its notes are there at once all the same.
  await put(path.join(home, ".claude", "projects", "-work-tool-plain", "memory", "plain.md"), "Plain");
  down = true;
  await second.syncNow();
  down = false;
  assert.equal((await second.syncNow()).skipped, "paused after a failure");
  await second.setLinkedFolderAllowed({ link, target, allowed: true });
  assert.deepEqual(await listedNotes(), ["One", "Plain", "Three", "Two"]);
});
