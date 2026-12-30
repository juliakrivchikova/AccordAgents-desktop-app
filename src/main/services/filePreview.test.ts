import assert from "node:assert/strict";
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { FILE_PREVIEW_TEXT_EDIT_LIMIT, parseCsv, utf8SafePrefixLength } from "../../shared/filePreview";
import type { FilePreviewChangedEvent } from "../../shared/types";
import { FilePreviewService, sha256 } from "./filePreview";
import { codexChartModules } from "./cliImport/codexChartModules";
import { VIEW_ONLY_FILE_REASON } from "./viewOnlyFiles";
import { WorkspaceFileResolver } from "./workspaceFiles";

async function setup(options: { worktrees?: string[] } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "aa-file-preview-"));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const userData = path.join(root, "userData");
  // The CLIs' folders live in a home of the test's own: the User's are never touched.
  const home = path.join(root, "home");
  const cliEnv: NodeJS.ProcessEnv = {};
  await mkdir(repo, { recursive: true });
  await mkdir(outside, { recursive: true });
  const events: FilePreviewChangedEvent[] = [];
  const resolver = new WorkspaceFileResolver(async () => options.worktrees ?? []);
  const service = new FilePreviewService(
    { conversationRepoPath: async (id) => (id === "chat" ? { repoPath: repo } : undefined) },
    resolver,
    userData,
    (event) => events.push(event),
    Date.now,
    // As the app passes it: the computer's variables and those enabled in Settings, read each time.
    { home, env: async () => cliEnv }
  );
  return { root, repo, outside, userData, home, cliEnv, service, events, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const waitFor = async (check: () => boolean, ms = 3_000): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

test("automatic visualization reads stay under the configured Codex home and reject links out and oversized files", async (t) => {
  const { root, outside, cliEnv, service, cleanup } = await setup();
  t.after(cleanup);
  cliEnv.CODEX_HOME = path.join(await realpath(root), "custom");
  const dir = path.join(cliEnv.CODEX_HOME, "visualizations");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "plot.html");
  const secret = path.join(outside, "private.html");
  await writeFile(file, "<p>Chart</p>");
  await writeFile(secret, "private");
  const alias = path.join(root, "alias");
  await symlink(cliEnv.CODEX_HOME, alias, "dir");
  cliEnv.CODEX_HOME = alias;
  assert.equal(await service.readVisualization(path.join(alias, "visualizations", "plot.html"), cliEnv), "<p>Chart</p>");
  assert.equal(await service.readVisualization(file, cliEnv), "<p>Chart</p>");
  assert.equal(await service.readVisualization(file, { HOME: outside }), null);
  const escaped = path.join(dir, "linked.html");
  await symlink(secret, escaped);
  const hard = path.join(dir, "hard.html");
  await link(secret, hard);
  const other = path.join(dir, "notes.txt");
  await writeFile(other, "notes");
  await writeFile(file, Buffer.alloc(8 * 1024 * 1024 + 1, 65));
  for (const denied of [file, secret, escaped, hard, other, "plot.html", path.join(dir, "gone.html"), null]) {
    assert.equal(await service.readVisualization(denied, cliEnv), null);
  }
});

test("the optional chart library rejects modified scripts and retries after failure", async (t) => {
  const downloads = t.mock.method(globalThis, "fetch", async () => new Response("modified"));
  await assert.rejects(codexChartModules(), /failed verification/);
  downloads.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(codexChartModules(), /Could not download/);
});

test("a text file reads whole and editable, in the project or outside it", async () => {
  const env = await setup();
  try {
    await writeFile(path.join(env.repo, "notes.md"), "# Hi\n");
    await writeFile(path.join(env.outside, "x.txt"), "outside\n");
    const inside = await env.service.read({ conversationId: "chat", path: "notes.md" });
    assert.equal(inside.kind, "markdown");
    assert.equal(inside.text, "# Hi\n");
    assert.equal(inside.editable, true);
    assert.equal(inside.hash, sha256(Buffer.from("# Hi\n")));
    // Where a file lies does not make it read-only (the User, 2026-12-08).
    const away = await env.service.read({ conversationId: "chat", path: path.join(env.outside, "x.txt") });
    assert.equal(away.insideWorkspace, false);
    assert.equal(away.editable, true);
    assert.equal(away.readOnlyReason, undefined);
    // Exactly at the limit is the whole file, editable outside the project too.
    await writeFile(path.join(env.outside, "edge.log"), "x".repeat(FILE_PREVIEW_TEXT_EDIT_LIMIT));
    const edge = await env.service.read({ conversationId: "chat", path: path.join(env.outside, "edge.log") });
    assert.equal(edge.truncated, false);
    assert.equal(edge.editable, true);
    // A large file says only that its start is shown, in the project or outside it.
    await writeFile(path.join(env.outside, "big.log"), "x".repeat(FILE_PREVIEW_TEXT_EDIT_LIMIT + 10));
    const bigAway = await env.service.read({ conversationId: "chat", path: path.join(env.outside, "big.log") });
    assert.equal(bigAway.truncated, true);
    assert.equal(bigAway.readOnlyReason, "Only the start of this file is shown, so it cannot be edited here.");
    await writeFile(path.join(env.repo, "big-inside.log"), "x".repeat(FILE_PREVIEW_TEXT_EDIT_LIMIT + 10));
    const bigInside = await env.service.read({ conversationId: "chat", path: "big-inside.log" });
    assert.equal(bigInside.readOnlyReason, "Only the start of this file is shown, so it cannot be edited here.");
  } finally {
    await env.cleanup();
  }
});

test("a file in a git worktree of the project counts as the project", async () => {
  const env = await setup();
  const worktree = path.join(env.root, "repo-feature");
  await mkdir(worktree);
  const { realpath } = await import("node:fs/promises");
  const withTree = await setup({ worktrees: [await realpath(worktree)] });
  try {
    // The second setup's chat points at its own repo; the worktree is listed for it.
    await writeFile(path.join(worktree, "a.ts"), "export {}\n");
    const preview = await withTree.service.read({ conversationId: "chat", path: path.join(worktree, "a.ts") });
    assert.equal(preview.insideWorkspace, true);
    assert.equal(preview.editable, true);
  } finally {
    await env.cleanup();
    await withTree.cleanup();
  }
});

test("binary content, a BOM, invalid UTF-8 and a large file are told apart", async () => {
  const env = await setup();
  try {
    await writeFile(path.join(env.repo, "blob.txt"), Buffer.from([0x61, 0x00, 0x62]));
    assert.equal((await env.service.read({ conversationId: "chat", path: "blob.txt" })).kind, "unsupported");

    await writeFile(path.join(env.repo, "bom.csv"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a,b\n")]));
    const bom = await env.service.read({ conversationId: "chat", path: "bom.csv" });
    assert.equal(bom.bom, true);
    assert.equal(bom.text, "a,b\n");

    await writeFile(path.join(env.repo, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    const latin = await env.service.read({ conversationId: "chat", path: "latin.txt" });
    assert.equal(latin.utf8, false);
    assert.equal(latin.editable, false);

    const big = "é".repeat(FILE_PREVIEW_TEXT_EDIT_LIMIT / 2 + 10);
    await writeFile(path.join(env.repo, "big.log"), big);
    const large = await env.service.read({ conversationId: "chat", path: "big.log" });
    assert.equal(large.truncated, true);
    assert.equal(large.editable, false);
    // Cut on a character boundary: the shown text is valid UTF-8 and only é's.
    assert.equal(large.utf8, true);
    assert.match(large.text ?? "", /^é+$/);
  } finally {
    await env.cleanup();
  }
});

test("a save writes in place; a change on disk since the read is a conflict, never overwritten", async () => {
  const env = await setup();
  const file = path.join(env.repo, "a.txt");
  try {
    await writeFile(file, "one\n");
    const preview = await env.service.read({ conversationId: "chat", path: "a.txt" });
    const saved = await env.service.write({ conversationId: "chat", path: "a.txt", content: "two\n", baseHash: preview.hash });
    assert.equal(saved.ok, true);
    assert.equal(await readFile(file, "utf8"), "two\n");

    await writeFile(file, "agent\n");
    const stale = await env.service.write({ conversationId: "chat", path: "a.txt", content: "mine\n", baseHash: preview.hash });
    assert.deepEqual(stale, { ok: false, conflict: true, reason: "changed" });
    assert.equal(await readFile(file, "utf8"), "agent\n");

    await rm(file);
    const gone = await env.service.write({ conversationId: "chat", path: "a.txt", content: "mine\n", baseHash: sha256(Buffer.from("agent\n")) });
    assert.deepEqual(gone, { ok: false, conflict: true, reason: "deleted" });
  } finally {
    await env.cleanup();
  }
});

test("a save keeps a symlink a symlink and writes the BOM back", async () => {
  const env = await setup();
  try {
    const target = path.join(env.repo, "real.csv");
    await writeFile(target, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a\n")]));
    await symlink(target, path.join(env.repo, "link.csv"));
    const preview = await env.service.read({ conversationId: "chat", path: "link.csv" });
    const saved = await env.service.write({ conversationId: "chat", path: "link.csv", content: "b\n", baseHash: preview.hash, bom: preview.bom });
    assert.equal(saved.ok, true);
    const { lstat } = await import("node:fs/promises");
    assert.equal((await lstat(path.join(env.repo, "link.csv"))).isSymbolicLink(), true);
    assert.deepEqual([...(await readFile(target))], [0xef, 0xbb, 0xbf, 0x62, 0x0a]);
  } finally {
    await env.cleanup();
  }
});

test("a file outside the project saves like any other; only the file the panel read is written", async () => {
  const env = await setup();
  const file = path.join(env.outside, "x.txt");
  const other = path.join(env.outside, "other.txt");
  try {
    await writeFile(file, "x");
    await writeFile(other, "other");
    const away = await env.service.read({ conversationId: "chat", path: file });
    const saved = await env.service.write({ conversationId: "chat", path: file, content: "y", baseHash: away.hash });
    assert.equal(saved.ok, true);
    assert.equal(await readFile(file, "utf8"), "y");

    // A path the panel never read is refused, even next to one it did.
    const unread = await env.service.write({ conversationId: "chat", path: other, content: "z", baseHash: sha256(Buffer.from("other")) });
    assert.equal(unread.ok, false);
    assert.equal(await readFile(other, "utf8"), "other");

    // A link put in the read file's place since leads elsewhere: that file was
    // not read, so nothing is written, and the panel hears the file was replaced.
    await rm(file);
    await symlink(other, file);
    const swapped = await env.service.write({ conversationId: "chat", path: file, content: "z", baseHash: sha256(Buffer.from("other")) });
    assert.deepEqual(swapped, { ok: false, conflict: true, reason: "replaced" });
    assert.equal(await readFile(other, "utf8"), "other");

    // A save never creates a file: the read one deleted is a conflict, and it stays gone.
    await rm(file);
    const gone = await env.service.write({ conversationId: "chat", path: file, content: "z", baseHash: saved.ok ? saved.hash : "" });
    assert.deepEqual(gone, { ok: false, conflict: true, reason: "deleted" });
    await assert.rejects(readFile(file, "utf8"));

    await writeFile(path.join(env.repo, "p.png"), Buffer.from([0x89, 0x50]));
    const image = await env.service.write({ conversationId: "chat", path: "p.png", content: "x", baseHash: sha256(Buffer.from([0x89, 0x50])) });
    assert.equal(image.ok, false);
  } finally {
    await env.cleanup();
  }
});

test("a file read read-only since it was read editable is no longer written", async () => {
  const env = await setup();
  const file = path.join(env.outside, "notes.txt");
  try {
    await writeFile(file, "a");
    const first = await env.service.read({ conversationId: "chat", path: file });
    assert.equal(first.editable, true);
    await chmod(file, 0o444);
    const again = await env.service.read({ conversationId: "chat", path: file });
    assert.equal(again.editable, false);
    await chmod(file, 0o644);
    const saved = await env.service.write({ conversationId: "chat", path: file, content: "b", baseHash: again.hash });
    assert.equal(saved.ok, false);
    assert.equal(await readFile(file, "utf8"), "a");
  } finally {
    await chmod(file, 0o644).catch(() => undefined);
    await env.cleanup();
  }
});

test("the protocol serves only what the panel was given, never dot files, never cross-origin", async () => {
  const env = await setup();
  try {
    await mkdir(path.join(env.repo, "site", "img"), { recursive: true });
    await writeFile(path.join(env.repo, "site", "index.html"), "<p>hi</p>");
    await writeFile(path.join(env.repo, "site", "img", "a.svg"), "<svg/>");
    await writeFile(path.join(env.repo, "site", ".env"), "SECRET=1");
    await writeFile(path.join(env.repo, "secret.txt"), "no");
    const page = await env.service.read({ conversationId: "chat", path: "site/index.html" });
    assert.equal(page.kind, "html");
    assert.ok(page.url?.startsWith("accord-file://"));
    const base = page.url!.slice(0, page.url!.lastIndexOf("/") + 1);

    const ok = await env.service.handleProtocolRequest(new Request(page.url!));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(ok.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(await ok.text(), "<p>hi</p>");
    assert.equal((await env.service.handleProtocolRequest(new Request(`${base}img/a.svg`))).status, 200);
    assert.equal((await env.service.handleProtocolRequest(new Request(`${base}.env`))).status, 404);
    assert.equal((await env.service.handleProtocolRequest(new Request(`${base}..%2Fsecret.txt`))).status, 404);
    assert.equal((await env.service.handleProtocolRequest(new Request("accord-file://not-a-token/index.html"))).status, 404);

    env.service.release(page.realPath);
    assert.equal((await env.service.handleProtocolRequest(new Request(page.url!))).status, 404);
  } finally {
    await env.cleanup();
  }
});

test("the watcher reports another program's change, not the panel's own save, and a deletion", async () => {
  const env = await setup();
  const file = path.join(env.repo, "w.txt");
  try {
    await writeFile(file, "a\n");
    const preview = await env.service.read({ conversationId: "chat", path: "w.txt" });
    await env.service.watch({ conversationId: "chat", path: "w.txt" });

    const saved = await env.service.write({ conversationId: "chat", path: "w.txt", content: "b\n", baseHash: preview.hash });
    assert.equal(saved.ok, true);

    // An agent replaces the file the usual way: write a temp file, rename it over.
    await writeFile(`${file}.tmp`, "c\n");
    await rename(`${file}.tmp`, file);
    await waitFor(() => env.events.some((event) => event.change === "changed"), 10_000);
    // The only change reported is the agent's: the panel's own save was never one.
    assert.deepEqual(env.events.map((event) => event.hash), [sha256(Buffer.from("c\n"))]);

    await rm(file);
    await waitFor(() => env.events.some((event) => event.change === "deleted"), 10_000);
  } finally {
    env.service.releaseAll();
    await env.cleanup();
  }
});

test("an unwatch that arrives before its watch leaves nothing watching", async () => {
  const env = await setup();
  const file = path.join(env.repo, "u.txt");
  try {
    await writeFile(file, "a\n");
    const preview = await env.service.read({ conversationId: "chat", path: "u.txt" });
    env.service.unwatch(preview.realPath);
    await env.service.watch({ conversationId: "chat", path: "u.txt" });
    await writeFile(file, "changed\n");
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(env.events.length, 0);
  } finally {
    env.service.releaseAll();
    await env.cleanup();
  }
});

test("unsaved edits are kept in userData until cleared", async () => {
  const env = await setup();
  try {
    await env.service.saveUnsaved({ conversationId: "chat", path: "a.txt", realPath: "/x/a.txt", baseHash: "h", text: "draft", updatedAt: "" });
    const listed = await env.service.listUnsaved();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].text, "draft");
    assert.equal(listed[0].conversationId, "chat");
    await env.service.clearUnsaved("/x/a.txt");
    assert.equal((await env.service.listUnsaved()).length, 0);
  } finally {
    await env.cleanup();
  }
});

test("CSV parsing follows RFC 4180 and stops at the row limit", () => {
  const parsed = parseCsv("a,\"b,c\",\"say \"\"hi\"\"\"\r\n1,\"two\nlines\",3\n", ",");
  assert.deepEqual(parsed.rows, [["a", "b,c", "say \"hi\""], ["1", "two\nlines", "3"]]);
  const limited = parseCsv("x\ny\nz\n", ",", 2);
  assert.equal(limited.rows.length, 2);
  assert.equal(limited.truncated, true);
});

test("a UTF-8 cut never splits a character", () => {
  const bytes = Buffer.from("aé");
  assert.equal(utf8SafePrefixLength(bytes, 2), 1);
  assert.equal(utf8SafePrefixLength(bytes, 3), 3);
});

test("a real git worktree of the chat's repository is read from git", async () => {
  const { execFileSync } = await import("node:child_process");
  const root = await mkdtemp(path.join(os.tmpdir(), "aa-worktree-"));
  try {
    const repo = path.join(root, "repo");
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
      stdio: "ignore",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
    });
    git("init", "-q");
    git("-c", "user.email=qa@example.invalid", "-c", "user.name=QA", "commit", "-q", "--allow-empty", "-m", "init");
    const worktree = path.join(root, "repo-task");
    git("worktree", "add", "-q", worktree);
    await writeFile(path.join(worktree, "x.ts"), "export {}\n");
    const resolver = new WorkspaceFileResolver();
    const inside = await resolver.resolve(repo, path.join(worktree, "x.ts"));
    assert.equal(inside.ok && inside.insideWorkspace, true);
    await writeFile(path.join(root, "loose.ts"), "x\n");
    const loose = await resolver.resolve(repo, path.join(root, "loose.ts"));
    assert.equal(loose.ok && loose.insideWorkspace, false);

    // A chat on a subfolder does not take in the rest of its repository.
    await mkdir(path.join(repo, "sub"));
    await mkdir(path.join(repo, "other"));
    await writeFile(path.join(repo, "other", "x.ts"), "x\n");
    const sibling = await new WorkspaceFileResolver().resolve(path.join(repo, "sub"), path.join(repo, "other", "x.ts"));
    assert.equal(sibling.ok && sibling.insideWorkspace, false);
    const linked = await new WorkspaceFileResolver().resolve(path.join(repo, "sub"), path.join(worktree, "x.ts"));
    assert.equal(linked.ok && linked.insideWorkspace, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the worktree list is cached, and a miss asks git again only after a few seconds", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aa-worktree-cache-"));
  try {
    const repo = path.join(root, "repo");
    const tree = path.join(root, "tree");
    await mkdir(repo);
    await mkdir(tree);
    await writeFile(path.join(tree, "a.ts"), "x");
    await writeFile(path.join(root, "loose.ts"), "x");
    const { realpath } = await import("node:fs/promises");
    const realTree = await realpath(tree);
    let now = 0;
    let calls = 0;
    const resolver = new WorkspaceFileResolver(async () => { calls += 1; return [realTree]; }, () => now);
    assert.equal((await resolver.resolve(repo, path.join(tree, "a.ts"))).ok, true);
    await resolver.resolve(repo, path.join(tree, "a.ts"));
    assert.equal(calls, 1, "a hit uses the cached list");
    await resolver.resolve(repo, path.join(root, "loose.ts"));
    assert.equal(calls, 1, "a miss right after a read does not ask git again");
    now = 6_000;
    await resolver.resolve(repo, path.join(root, "loose.ts"));
    assert.equal(calls, 2, "a later miss does");
    const failing = new WorkspaceFileResolver(async () => { throw new Error("git missing"); });
    const outside = await failing.resolve(repo, path.join(tree, "a.ts"));
    assert.equal(outside.ok && outside.insideWorkspace, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the panel writes only files it read as editable, never inside .git, never too much", async () => {
  const env = await setup();
  try {
    await writeFile(path.join(env.repo, "unread.txt"), "x");
    const unread = await env.service.write({ conversationId: "chat", path: "unread.txt", content: "y", baseHash: sha256(Buffer.from("x")) });
    assert.equal(unread.ok, false);
    assert.equal(await readFile(path.join(env.repo, "unread.txt"), "utf8"), "x");

    await mkdir(path.join(env.repo, ".git"), { recursive: true });
    await writeFile(path.join(env.repo, ".git", "config"), "[core]\n");
    const config = await env.service.read({ conversationId: "chat", path: ".git/config" });
    assert.equal(config.editable, false);
    const refused = await env.service.write({ conversationId: "chat", path: ".git/config", content: "[x]\n", baseHash: config.hash });
    assert.equal(refused.ok, false);

    await writeFile(path.join(env.repo, "small.txt"), "s");
    const small = await env.service.read({ conversationId: "chat", path: "small.txt" });
    const huge = await env.service.write({ conversationId: "chat", path: "small.txt", content: "z".repeat(FILE_PREVIEW_TEXT_EDIT_LIMIT + 10), baseHash: small.hash });
    assert.equal(huge.ok, false);
    assert.equal(await readFile(path.join(env.repo, "small.txt"), "utf8"), "s");

    const html = path.join(env.repo, "page.html");
    await writeFile(html, "<p>a</p>");
    const page = await env.service.read({ conversationId: "chat", path: "page.html" });
    assert.equal(page.editable, true);
    const savedPage = await env.service.write({ conversationId: "chat", path: "page.html", content: "<p>b</p>", baseHash: page.hash });
    assert.equal(savedPage.ok, true);
  } finally {
    await env.cleanup();
  }
});

/** Reads a file in the panel and tries to save it; returns what the panel said and the file after. */
async function readAndSave(env: Awaited<ReturnType<typeof setup>>, file: string, before: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, before);
  return readAndSaveExisting(env, file);
}

async function readAndSaveExisting(env: Awaited<ReturnType<typeof setup>>, file: string) {
  const preview = await env.service.read({ conversationId: "chat", path: file });
  const saved = await env.service.write({ conversationId: "chat", path: file, content: "changed by the panel\n", baseHash: preview.hash });
  return { preview, saved, after: await readFile(file, "utf8") };
}

test("configuration and sign-in files of the app and the CLIs open view-only and are never saved", async () => {
  const env = await setup();
  try {
    const closed = [
      // AccordAgents: anything in its own data folder.
      path.join(env.userData, "settings.json"),
      path.join(env.userData, "attachments", "a.txt"),
      // The app's files in a chat folder.
      path.join(env.userData, "chats", "c1", "history.md"),
      path.join(env.userData, "chats", "c1", "history.json"),
      path.join(env.userData, "chats", "c1", "attachments", "f.txt"),
      path.join(env.userData, "chats", "c1", ".claude", "settings.local.json"),
      // Claude Code, user and project level, its state file and its sign-in.
      path.join(env.home, ".claude", "settings.json"),
      path.join(env.home, ".claude", "settings.local.json"),
      path.join(env.home, ".claude", ".credentials.json"),
      path.join(env.home, ".claude.json"),
      path.join(env.repo, ".claude", "settings.json"),
      path.join(env.repo, ".claude", "settings.local.json"),
      path.join(env.repo, ".mcp.json"),
      // Codex.
      path.join(env.home, ".codex", "config.toml"),
      path.join(env.home, ".codex", "auth.json"),
      path.join(env.home, ".codex", "hooks.json"),
      path.join(env.repo, ".codex", "config.toml"),
      // Antigravity (agy).
      path.join(env.home, ".gemini", "config", "mcp_config.json"),
      path.join(env.home, ".gemini", "config", "config.json"),
      path.join(env.home, ".gemini", "antigravity-cli", "settings.json"),
      path.join(env.home, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
      path.join(env.home, ".gemini", "antigravity-cli", "cache", "acp-auth-state.json"),
      path.join(env.repo, ".agents", "hooks.json"),
      // Grok Build.
      path.join(env.home, ".grok", "config.toml"),
      path.join(env.home, ".grok", "auth.json"),
      path.join(env.repo, ".grok", "config.toml")
    ];
    for (const file of closed) {
      const { preview, saved, after } = await readAndSave(env, file, "secret\n");
      assert.equal(preview.editable, false, file);
      assert.equal(preview.readOnlyReason, VIEW_ONLY_FILE_REASON, file);
      assert.equal(saved.ok, false, file);
      assert.equal(after, "secret\n", file);
    }
  } finally {
    await env.cleanup();
  }
});

test("a closed file stays closed through a link, a linked folder, a dotfiles link and a moved CLI folder", async () => {
  const env = await setup();
  try {
    // A link anywhere pointing at Claude Code's settings.
    const settings = path.join(env.home, ".claude", "settings.json");
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, "{}\n");
    await symlink(settings, path.join(env.outside, "looks-harmless.json"));
    const viaLink = await readAndSaveExisting(env, path.join(env.outside, "looks-harmless.json"));
    assert.equal(viaLink.preview.editable, false);
    assert.equal(viaLink.saved.ok, false);
    assert.equal(viaLink.after, "{}\n");

    // ~/.codex is a link to a dotfiles folder: its file opened by the real path.
    const dotCodex = path.join(env.root, "dotfiles", "codex");
    await mkdir(dotCodex, { recursive: true });
    await symlink(dotCodex, path.join(env.home, ".codex"));
    const viaFolder = await readAndSave(env, path.join(dotCodex, "config.toml"), "model = \"x\"\n");
    assert.equal(viaFolder.preview.editable, false);
    assert.equal(viaFolder.saved.ok, false);
    assert.equal(viaFolder.after, "model = \"x\"\n");

    // ~/.grok/config.toml is itself a link into dotfiles.
    const grokTarget = path.join(env.root, "dotfiles", "grok.toml");
    await writeFile(grokTarget, "a = 1\n");
    await mkdir(path.join(env.home, ".grok"), { recursive: true });
    await symlink(grokTarget, path.join(env.home, ".grok", "config.toml"));
    const viaDotfile = await readAndSaveExisting(env, grokTarget);
    assert.equal(viaDotfile.preview.editable, false);
    assert.equal(viaDotfile.after, "a = 1\n");

    // CLAUDE_CONFIG_DIR moves Claude Code's folder; a link into the app's data folder.
    env.cliEnv.CLAUDE_CONFIG_DIR = path.join(env.root, "claude-config");
    const moved = await readAndSave(env, path.join(env.root, "claude-config", "settings.json"), "{}\n");
    assert.equal(moved.preview.editable, false);
    assert.equal(moved.saved.ok, false);
    await mkdir(env.userData, { recursive: true });
    await writeFile(path.join(env.userData, "state.txt"), "s\n");
    await symlink(path.join(env.userData, "state.txt"), path.join(env.outside, "state-link.txt"));
    const intoUserData = await readAndSaveExisting(env, path.join(env.outside, "state-link.txt"));
    assert.equal(intoUserData.preview.editable, false);
    assert.equal(intoUserData.after, "s\n");
    // A member's file in a chat folder that is a link to the app's own file is closed too.
    await mkdir(path.join(env.userData, "chats", "c2"), { recursive: true });
    await symlink(path.join(env.userData, "state.txt"), path.join(env.userData, "chats", "c2", "notes.md"));
    const memberLink = await readAndSaveExisting(env, path.join(env.userData, "chats", "c2", "notes.md"));
    assert.equal(memberLink.preview.editable, false);
    assert.equal(memberLink.after, "s\n");
    // Hard links, which realpath does not see: to the app's file from a chat folder, to a CLI's config from anywhere.
    await link(path.join(env.userData, "state.txt"), path.join(env.userData, "chats", "c2", "plan.md"));
    const memberHardLink = await readAndSaveExisting(env, path.join(env.userData, "chats", "c2", "plan.md"));
    assert.equal(memberHardLink.preview.editable, false);
    assert.equal(memberHardLink.after, "s\n");
    // (CLAUDE_CONFIG_DIR moved Claude Code's folder above: its settings are there now.)
    await link(path.join(env.root, "claude-config", "settings.json"), path.join(env.outside, "settings-copy.json"));
    const configHardLink = await readAndSaveExisting(env, path.join(env.outside, "settings-copy.json"));
    assert.equal(configHardLink.preview.editable, false);
    assert.equal(configHardLink.after, "{}\n");

    // The save guard itself refuses: a file read as editable that is a CLI's config by the time it is saved.
    const later = path.join(env.root, "later-home", "config.toml");
    await mkdir(path.dirname(later), { recursive: true });
    await writeFile(later, "x\n");
    const read = await env.service.read({ conversationId: "chat", path: later });
    assert.equal(read.editable, true);
    env.cliEnv.CODEX_HOME = path.dirname(later);
    const refused = await env.service.write({ conversationId: "chat", path: later, content: "y\n", baseHash: read.hash });
    assert.deepEqual(refused, { ok: false, conflict: false, error: VIEW_ONLY_FILE_REASON });
    assert.equal(await readFile(later, "utf8"), "x\n");
  } finally {
    await env.cleanup();
  }
});

test("instructions, skills, memory and other programs' settings stay editable, also through a link", async () => {
  const env = await setup();
  try {
    const open = [
      path.join(env.home, ".claude", "CLAUDE.md"),
      path.join(env.home, ".claude", "skills", "review", "SKILL.md"),
      path.join(env.home, ".claude", "projects", "p", "memory", "MEMORY.md"),
      path.join(env.home, ".codex", "AGENTS.md"),
      path.join(env.home, ".codex", "prompts", "fix.md"),
      path.join(env.home, ".gemini", "config", "skills", "s", "SKILL.md"),
      path.join(env.home, ".grok", "memory-v2", "global", "note.md"),
      path.join(env.repo, "AGENTS.md"),
      path.join(env.repo, ".claude", "skills", "x", "SKILL.md"),
      path.join(env.home, "Library", "Application Support", "Code", "User", "settings.json"),
      path.join(env.repo, ".vscode", "settings.json"),
      // What a member wrote in its chat folder (a chat with no project), the User's decision 2026-12-08.
      path.join(env.userData, "chats", "c1", "notes.md"),
      path.join(env.userData, "chats", "c1", "drafts", "plan.md")
    ];
    for (const file of open) {
      const { preview, saved, after } = await readAndSave(env, file, "text\n");
      assert.equal(preview.editable, true, file);
      assert.equal(saved.ok, true, file);
      assert.equal(after, "changed by the panel\n", file);
    }
    await symlink(path.join(env.home, ".claude", "CLAUDE.md"), path.join(env.outside, "claude-md-link.md"));
    const linked = await readAndSaveExisting(env, path.join(env.outside, "claude-md-link.md"));
    assert.equal(linked.preview.editable, true);
    assert.equal(linked.saved.ok, true);
  } finally {
    await env.cleanup();
  }
});

test("a read-only file opens read-only and a save is refused", async () => {
  const env = await setup();
  const file = path.join(env.repo, "locked.txt");
  try {
    await writeFile(file, "x");
    await chmod(file, 0o444);
    const preview = await env.service.read({ conversationId: "chat", path: "locked.txt" });
    assert.equal(preview.editable, false);
    assert.match(preview.readOnlyReason ?? "", /permission/);
  } finally {
    await chmod(file, 0o644).catch(() => undefined);
    await env.cleanup();
  }
});

test("a text file too big to edit is read only as far as it is shown", async () => {
  const env = await setup();
  try {
    const big = "a".repeat(FILE_PREVIEW_TEXT_EDIT_LIMIT + 1_000);
    await writeFile(path.join(env.repo, "big.log"), big);
    const preview = await env.service.read({ conversationId: "chat", path: "big.log" });
    assert.equal(preview.truncated, true);
    assert.equal(preview.text?.length, FILE_PREVIEW_TEXT_EDIT_LIMIT);
    assert.match(preview.hash, /^\d+:/, "compared by size and time, not hashed whole");
  } finally {
    await env.cleanup();
  }
});

test("the protocol never serves through a symlink out of the tree, a nested dot folder, or a sibling of an outside page", async () => {
  const env = await setup();
  try {
    await mkdir(path.join(env.repo, "site", "assets", ".git"), { recursive: true });
    await writeFile(path.join(env.repo, "site", "index.html"), "<p>hi</p>");
    await writeFile(path.join(env.repo, "site", "assets", ".git", "config"), "x");
    await writeFile(path.join(env.repo, "secret.txt"), "no");
    await symlink(path.join(env.repo, "secret.txt"), path.join(env.repo, "site", "leak.txt"));
    const page = await env.service.read({ conversationId: "chat", path: "site/index.html" });
    const base = page.url!.slice(0, page.url!.lastIndexOf("/") + 1);
    assert.equal((await env.service.handleProtocolRequest(new Request(`${base}leak.txt`))).status, 404);
    assert.equal((await env.service.handleProtocolRequest(new Request(`${base}assets/.git/config`))).status, 404);

    await writeFile(path.join(env.outside, "page.html"), "<p>out</p>");
    await writeFile(path.join(env.outside, "sibling.txt"), "s");
    const away = await env.service.read({ conversationId: "chat", path: path.join(env.outside, "page.html") });
    const awayBase = away.url!.slice(0, away.url!.lastIndexOf("/") + 1);
    assert.equal((await env.service.handleProtocolRequest(new Request(away.url!))).status, 200);
    // A page outside the project gets only itself: a request for its neighbour returns the page, never the neighbour.
    const neighbour = await env.service.handleProtocolRequest(new Request(`${awayBase}sibling.txt`));
    assert.equal(await neighbour.text(), "<p>out</p>");
    assert.equal(env.service.isGrantedUrl(page.url!), true);
    env.service.releaseAll();
    assert.equal(env.service.isGrantedUrl(page.url!), false);
  } finally {
    await env.cleanup();
  }
});

test("unsaved copies: too large is refused, a broken copy is skipped and kept, a clear after a save wins", async () => {
  const env = await setup();
  try {
    await assert.rejects(env.service.saveUnsaved({
      conversationId: "chat", path: "a", realPath: "/x/a", baseHash: "h", text: "z".repeat(9 * 1024 * 1024), updatedAt: ""
    }));
    const save = env.service.saveUnsaved({ conversationId: "chat", path: "a", realPath: "/x/a", baseHash: "h", text: "t", updatedAt: "" });
    const clear = env.service.clearUnsaved("/x/a");
    await Promise.all([save, clear]);
    assert.equal((await env.service.listUnsaved()).length, 0);
    await mkdir(path.join(env.userData, "unsaved-edits"), { recursive: true });
    await writeFile(path.join(env.userData, "unsaved-edits", "broken.json"), "{not json");
    await env.service.saveUnsaved({ conversationId: "chat", path: "b", realPath: "/x/b", baseHash: "h", text: "keep", updatedAt: "" });
    const listed = await env.service.listUnsaved();
    assert.deepEqual(listed.map((edit) => edit.text), ["keep"]);
    assert.ok((await readdir(path.join(env.userData, "unsaved-edits"))).includes("broken.json"));
  } finally {
    await env.cleanup();
  }
});
