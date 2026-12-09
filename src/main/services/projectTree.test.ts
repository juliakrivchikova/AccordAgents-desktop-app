import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ProjectTreeEntry, ProjectTreeEvent, ProjectTreeListing } from "../../shared/types";
import { ProjectTreeService } from "./projectTree";
import { matchProjectPaths } from "./projectTree/filterMatch";
import { readFolderEntries } from "./projectTree/folderListing";
import { FolderWatchers, type FolderChange } from "./projectTree/folderWatchers";
import { parseGitStatus } from "./projectTree/gitMarks";
import { ProjectFilter, walkProjectFiles } from "./projectTree/projectFilter";

async function fixture(): Promise<{ root: string; outside: string; cleanup: () => Promise<void> }> {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "project-tree-")));
  const root = path.join(base, "project");
  const outside = path.join(base, "outside");
  await mkdir(path.join(root, "src", "deep"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(root, "src", "a.ts"), "a");
  await writeFile(path.join(root, "README.md"), "r");
  await symlink(outside, path.join(root, "out"));
  await symlink(root, path.join(root, "src", "loop"));
  await symlink(path.join(root, "src", "deep"), path.join(root, "deep-link"));
  await symlink(path.join(root, "nothing"), path.join(root, "broken"));
  return { root, outside, cleanup: () => rm(base, { recursive: true, force: true }) };
}

function service(root: string, events: ProjectTreeEvent[] = []): ProjectTreeService {
  return new ProjectTreeService({
    chats: { conversationRepoPath: async (id) => (id === "chat" ? { repoPath: root } : id === "bare" ? {} : undefined) },
    git: async () => ({ stdout: "", exitCode: 128 }),
    repoFiles: async () => [],
    forgetRepoFiles: () => undefined,
    emit: (event) => events.push(event),
    debounceMs: 20,
    gitSettleMs: 20
  });
}

function entries(listing: ProjectTreeListing): Array<[string, string]> {
  assert.ok(listing.ok, listing.ok ? "" : listing.message);
  return listing.entries.map((entry) => [entry.name, entry.kind]);
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("a folder lists sorted with its links told apart; nothing outside the project is read", async () => {
  const { root, cleanup } = await fixture();
  const tree = service(root);
  try {
    assert.deepEqual(entries(await tree.list({ conversationId: "chat", dir: "" })), [
      ["deep-link", "dir-link"], ["out", "outside-link"], ["src", "dir"], ["broken", "broken-link"], ["README.md", "file"]
    ]);
    assert.deepEqual(entries(await tree.list({ conversationId: "chat", dir: "src" })), [["deep", "dir"], ["loop", "loop-link"], ["a.ts", "file"]]);
    for (const dir of ["out", "../", "/etc", "src/loop/../.."]) {
      const listing = await tree.list({ conversationId: "chat", dir });
      assert.equal(listing.ok, false, dir);
      if (!listing.ok) assert.ok(listing.error === "outside" || listing.error === "invalid", `${dir}: ${listing.error}`);
    }
    // A link to a folder inside the project opens like it.
    assert.deepEqual(await tree.list({ conversationId: "chat", dir: "deep-link" }).then(entries), []);
    const bare = await tree.list({ conversationId: "bare", dir: "" });
    assert.equal(bare.ok ? "" : bare.error, "no-project");
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("a big folder comes in parts", async () => {
  const { root, cleanup } = await fixture();
  const tree = service(root);
  try {
    await mkdir(path.join(root, "many"));
    await Promise.all(Array.from({ length: 25 }, (_, index) => writeFile(path.join(root, "many", `f${index}.txt`), "")));
    const first = await tree.list({ conversationId: "chat", dir: "many", limit: 10 });
    assert.ok(first.ok);
    assert.deepEqual([first.entries.length, first.total, first.entries[2].name], [10, 25, "f2.txt"]);
    // "Show the next" asks for the next part only.
    const next = await tree.list({ conversationId: "chat", dir: "many", offset: 20, limit: 10 });
    assert.deepEqual(next.ok ? next.entries.map((entry) => entry.name) : [], ["f20.txt", "f21.txt", "f22.txt", "f23.txt", "f24.txt"]);
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("an open folder is watched once however often it is opened, sends what changed, and lets go with its last close", async () => {
  const { root, cleanup } = await fixture();
  const events: ProjectTreeEvent[] = [];
  const tree = service(root, events);
  try {
    await tree.list({ conversationId: "chat", dir: "src", watch: true });
    await tree.list({ conversationId: "chat", dir: "src", watch: true });
    assert.deepEqual(tree.stats(), { folders: 1, watching: 1, gitWatches: 0, filterThread: false });
    await writeFile(path.join(root, "src", "b.ts"), "b");
    await until(() => events.some((event) => event.kind === "folder"));
    const change = events.find((event) => event.kind === "folder");
    assert.deepEqual(change && change.kind === "folder" ? [change.dir, change.added.map((entry) => entry.name), change.removed, change.total] : [], ["src", ["b.ts"], [], 4]);
    tree.close({ root, dir: "src" });
    assert.equal(tree.stats().watching, 1);
    tree.close({ root, dir: "src" });
    assert.deepEqual(tree.stats(), { folders: 0, watching: 0, gitWatches: 0, filterThread: false });
    await tree.list({ conversationId: "chat", dir: "", watch: true });
    await tree.list({ conversationId: "chat", dir: "src/deep", watch: true });
    tree.closeProject(root);
    assert.deepEqual(tree.stats(), { folders: 0, watching: 0, gitWatches: 0, filterThread: false });
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("git's porcelain status becomes the project's marks, relative to the project folder", () => {
  const output = [
    "# branch.oid 0123", "# branch.head beta",
    "1 .M N... 100644 100644 100644 aaa bbb app/src/a b.ts",
    "1 A. N... 000000 100644 100644 000 ccc app/src/added.ts",
    "1 .D N... 100644 100644 000000 ddd ddd app/gone.ts",
    "2 R. N... 100644 100644 100644 eee fff R100 app/renamed.ts", "app/old.ts",
    "u UU N... 100644 100644 100644 100644 g h i app/conflict.ts",
    "? app/new/", "? other/x.ts", ""
  ].join("\0");
  assert.deepEqual(parseGitStatus(output, "app/"), {
    branch: "beta",
    changes: { "src/a b.ts": "M", "src/added.ts": "U", "renamed.ts": "M", "conflict.ts": "M", "new/": "U" }
  });
});

test("the filter ranks name matches first and marks what matched", () => {
  const paths = ["src/panel/index.ts", "docs/side-panel.md", "src/files/file-panel.tsx", "src/p-a-n-e-l.ts", "src/other.ts"];
  const { matches, total } = matchProjectPaths(paths, paths.map((item) => item.toLowerCase()), "panel", 3);
  assert.equal(total, 4);
  assert.deepEqual(matches.map((match) => [match.path, match.ranges]), [
    ["docs/side-panel.md", [[10, 15]]],
    ["src/files/file-panel.tsx", [[15, 20]]],
    ["src/panel/index.ts", [[4, 9]]]
  ]);
});

test("the filter runs on its own thread over a folder that is not a repository, and the thread stops with the tree", async () => {
  const { root, cleanup } = await fixture();
  const tree = new ProjectTreeService({
    chats: { conversationRepoPath: async () => ({ repoPath: root }) },
    git: async () => ({ stdout: "", exitCode: 128 }),
    repoFiles: async () => [],
    forgetRepoFiles: () => undefined,
    emit: () => undefined,
    filterWorkerPath: path.join(__dirname, "projectTree", "filterWorker.js")
  });
  try {
    await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(root, "node_modules", "pkg", "a.ts"), "");
    const result = await tree.filter({ conversationId: "chat", query: "a.ts" });
    assert.deepEqual([result.matches.map((match) => match.path), result.walked], [["src/a.ts"], true]);
    assert.equal(tree.stats().filterThread, true);
    tree.releaseAll();
    assert.equal(tree.stats().filterThread, false);
    assert.deepEqual(await walkProjectFiles(root, 1).then((walk) => [walk.paths.length, walk.capped]), [1, true]);
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("git marks and ignored names come from the project's real repository", async (t) => {
  const { root, cleanup } = await fixture();
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
  } catch {
    await cleanup();
    t.skip("git is not available");
    return;
  }
  const run = (cwd: string, args: string[], input?: string) => {
    try {
      return Promise.resolve({ stdout: execFileSync("git", args, { cwd, input, encoding: "utf8" }), exitCode: 0 });
    } catch (error) {
      const failure = error as { stdout?: string; status?: number };
      return Promise.resolve({ stdout: failure.stdout ?? "", exitCode: failure.status ?? 1 });
    }
  };
  const tree = new ProjectTreeService({
    chats: { conversationRepoPath: async () => ({ repoPath: root }) },
    git: run,
    repoFiles: async () => [],
    forgetRepoFiles: () => undefined,
    emit: () => undefined
  });
  try {
    await writeFile(path.join(root, ".gitignore"), "dist/\n*.log\n");
    await mkdir(path.join(root, "dist"));
    execFileSync("git", ["add", "README.md"], { cwd: root });
    const git = await tree.git("chat");
    assert.equal(git.repo, true);
    assert.equal(git.changes["README.md"], "U");
    assert.equal(git.changes["src/"], "U");
    assert.deepEqual(await tree.ignored({ conversationId: "chat", dir: "", names: ["dist/", "x.log", "src/", "README.md"] }), ["dist/", "x.log"]);
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("an open folder removed lets its watch go, and made again it is read and watched afresh", async () => {
  const { root, cleanup } = await fixture();
  const events: ProjectTreeEvent[] = [];
  const tree = service(root, events);
  try {
    await tree.list({ conversationId: "chat", dir: "src", watch: true });
    await tree.list({ conversationId: "chat", dir: "src/deep", watch: true });
    assert.equal(tree.stats().watching, 2);
    await rm(path.join(root, "src", "deep"), { recursive: true });
    // The window coming back reads every open folder (the removed one's own event may not come).
    await tree.refresh("chat");
    await until(() => events.some((event) => event.kind === "folder" && event.dir === "src/deep" && event.gone === true));
    assert.equal(tree.stats().watching, 1);
    await mkdir(path.join(root, "src", "deep"));
    await writeFile(path.join(root, "src", "deep", "x.ts"), "");
    tree.close({ root, dir: "src/deep" });
    assert.deepEqual(entries(await tree.list({ conversationId: "chat", dir: "src/deep", watch: true })), [["x.ts", "file"]]);
    assert.equal(tree.stats().watching, 2);
    await writeFile(path.join(root, "src", "deep", "y.ts"), "");
    await until(() => events.some((event) => event.kind === "folder" && event.dir === "src/deep" && event.added.some((entry) => entry.name === "y.ts")));
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("a folder that now leads outside the project is not read, opened or watched", async () => {
  const { root, outside, cleanup } = await fixture();
  const events: ProjectTreeEvent[] = [];
  const tree = service(root, events);
  try {
    await writeFile(path.join(outside, "secret.txt"), "");
    await assert.rejects(readFolderEntries(path.join(root, "out"), root));
    await tree.list({ conversationId: "chat", dir: "src/deep", watch: true });
    await rm(path.join(root, "src", "deep"), { recursive: true });
    await symlink(outside, path.join(root, "src", "deep"));
    await tree.refresh("chat");
    await until(() => events.some((event) => event.kind === "folder" && event.dir === "src/deep" && event.gone === true));
    assert.ok(!events.some((event) => event.kind === "folder" && event.added.some((entry) => entry.name === "secret.txt")));
  } finally {
    tree.releaseAll();
    await cleanup();
  }
});

test("a change read during a folder's first read is what the first read gives and what later changes start from", async () => {
  const reads: Array<(entries: ProjectTreeEntry[]) => void> = [];
  const changes: FolderChange[] = [];
  let fire = (): void => undefined;
  const folders = new FolderWatchers({
    read: () => new Promise((resolve) => reads.push(resolve)),
    emit: (change) => changes.push(change),
    watch: (_dir, onEvent) => {
      fire = onEvent;
      return { close: () => undefined };
    },
    debounceMs: 0
  });
  const file = (name: string): ProjectTreeEntry => ({ name, kind: "file" });
  const target = { root: "/p", dir: "src", absoluteDir: "/p/src" };
  const listed = folders.list(target, true);
  fire();
  await until(() => reads.length === 2);
  reads[1]([file("b")]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  reads[0]([file("a")]);
  assert.deepEqual((await listed).map((entry) => entry.name), ["b"]);
  fire();
  await until(() => reads.length === 3);
  reads[2]([file("b"), file("c")]);
  await until(() => changes.length === 1);
  assert.deepEqual([changes[0].added.map((entry) => entry.name), changes[0].removed], [["c"], []]);
  folders.closeAll();
});

test("a filter closed while its file list is read starts no thread", async () => {
  let give: (paths: string[]) => void = () => undefined;
  const filter = new ProjectFilter({
    isRepo: async () => true,
    repoFiles: () => new Promise((resolve) => { give = resolve; })
  }, path.join(__dirname, "projectTree", "filterWorker.js"));
  const asked = filter.filter("/p", "a", 10);
  await new Promise((resolve) => setTimeout(resolve, 10));
  filter.stop();
  give(["a.ts"]);
  await assert.rejects(asked);
  assert.equal(filter.running, false);
});
