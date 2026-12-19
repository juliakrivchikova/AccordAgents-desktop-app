import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { mirrorUpSyncRsyncOptions } from "../remoteMirrorSync";
import { extractProjectTar, TarRefused } from "./extract";
import { writeProjectSnapshot } from "./snapshot";

function tmp(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Every entry under `root`: path, kind, mode, link target, SHA-256. */
function manifest(root: string): string[] {
  const lines: string[] = [];
  const walk = (relative: string): void => {
    const absolute = path.join(root, relative);
    const stats = fs.lstatSync(absolute);
    const mode = (stats.mode & 0o7777).toString(8);
    if (stats.isSymbolicLink()) lines.push(`${relative} link ${fs.readlinkSync(absolute)}`);
    else if (stats.isDirectory()) {
      lines.push(`${relative || "."} dir ${mode}`);
      for (const name of fs.readdirSync(absolute).sort()) walk(relative ? `${relative}/${name}` : name);
    } else lines.push(`${relative} file ${mode} ${createHash("sha256").update(fs.readFileSync(absolute)).digest("hex")}`);
  };
  walk("");
  return lines;
}

/** A project with what a copy must carry and leave out. `fileNamedLikeAFolder`:
 *  a top-level file called like an excluded folder, which GNU rsync's
 *  `--exclude=/build/***` keeps and macOS's openrsync leaves out. */
function project(root: string, fileNamedLikeAFolder: boolean): void {
  const write = (relative: string, content: string, mode = 0o644): void => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), content);
    fs.chmodSync(path.join(root, relative), mode);
  };
  write("README.md", "# project\n");
  write("scripts/run.sh", "#!/bin/sh\necho run\n", 0o755);
  write("scripts/not-executable.sh", "#!/bin/sh\necho no\n", 0o644);
  write("secret.txt", "mine\n", 0o600);
  write(".git/HEAD", "ref: refs/heads/main\n");
  write(".git/objects/ab/cdef", "object");
  write("src/deep/very/".concat("long-name-".repeat(12), ".ts"), "export {};\n");
  write("src/ünïcode файл.txt", "текст\n");
  write("src/build/kept.txt", "a nested build folder is kept\n");
  if (fileNamedLikeAFolder) write("build", "a top-level file called build is kept\n");
  write("dist/out.js", "left out\n");
  write("node_modules/pkg/index.js", "left out\n");
  write("src/node_modules/pkg/index.js", "left out at any depth\n");
  write(".agents/skills/s/SKILL.md", "kept\n");
  write(".DS_Store", "left out\n");
  fs.mkdirSync(path.join(root, "empty"));
  fs.symlinkSync("README.md", path.join(root, "link-inside"));
  fs.symlinkSync("../outside-the-project", path.join(root, "link-outward"));
  fs.symlinkSync("/etc/hosts", path.join(root, "link-absolute"));
  fs.chmodSync(path.join(root, "scripts"), 0o750);
}

test("the snapshot unpacks to what rsync copies of the same tree: paths, modes, links, content", async (t) => {
  const version = spawnSync("rsync", ["--version"], { encoding: "utf8" });
  if (process.platform === "win32" || version.status !== 0) {
    t.skip("rsync is not here");
    return;
  }
  const dir = tmp(t);
  const source = path.join(dir, "project");
  fs.mkdirSync(source, { mode: 0o755 });
  project(source, !/openrsync/.test(version.stdout));
  const viaRsync = path.join(dir, "rsync");
  fs.mkdirSync(viaRsync);
  const rsync = spawnSync("rsync", [...mirrorUpSyncRsyncOptions(), `${source}/`, `${viaRsync}/`], { encoding: "utf8" });
  assert.equal(rsync.status, 0, rsync.stderr);
  const snapshot = await writeProjectSnapshot(source, path.join(dir, "snapshots"));
  const viaSnapshot = path.join(dir, "snapshot");
  fs.mkdirSync(viaSnapshot, { mode: 0o700 });
  await extractProjectTar(snapshot.file, viaSnapshot);
  assert.deepEqual(manifest(viaSnapshot), manifest(viaRsync));
  assert.ok(manifest(viaSnapshot).some((line) => line.startsWith("link-outward link ../outside-the-project")), "a link is copied as it is, not followed");
  assert.equal(snapshot.sha256, createHash("sha256").update(fs.readFileSync(snapshot.file)).digest("hex"));
  assert.equal(snapshot.bytes, fs.statSync(snapshot.file).size);
});

/** A tar as a hostile sender could write it. */
function tarOf(entries: Array<{ name: string; type: string; content?: string; link?: string; mode?: number }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const content = Buffer.from(entry.content ?? "");
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, "utf8");
    header.write(`${(entry.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header.write(entry.type, 156, 1, "ascii");
    header.write(entry.link ?? "", 157, 100, "utf8");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

test("nothing in a snapshot leads out of its folder: .., absolute paths, through a link, twice, hard links", async (t) => {
  const dir = tmp(t);
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  const cases: Array<{ name: string; entries: Parameters<typeof tarOf>[0] }> = [
    { name: "dot-dot", entries: [{ name: "./", type: "5" }, { name: "./../outside/escaped", type: "0", content: "x" }] },
    { name: "dot-dot inside", entries: [{ name: "./", type: "5" }, { name: "./a/", type: "5" }, { name: "./a/../../outside/escaped", type: "0", content: "x" }] },
    { name: "absolute", entries: [{ name: "./", type: "5" }, { name: `${outside}/escaped`, type: "0", content: "x" }] },
    { name: "through a link", entries: [{ name: "./", type: "5" }, { name: "./out", type: "2", link: outside }, { name: "./out/escaped", type: "0", content: "x" }] },
    { name: "a link written over", entries: [{ name: "./", type: "5" }, { name: "./out", type: "2", link: `${outside}/escaped` }, { name: "./out", type: "0", content: "x" }] },
    { name: "hard link", entries: [{ name: "./", type: "5" }, { name: "./hard", type: "1", link: `${outside}/escaped` }] },
    { name: "a folder it did not make", entries: [{ name: "./", type: "5" }, { name: "./nowhere/escaped", type: "0", content: "x" }] }
  ];
  for (const item of cases) {
    const archive = path.join(dir, `${item.name}.tar`);
    fs.writeFileSync(archive, tarOf(item.entries));
    const into = path.join(dir, `into-${item.name}`);
    fs.mkdirSync(into);
    await assert.rejects(extractProjectTar(archive, into), TarRefused, item.name);
    assert.deepEqual(fs.readdirSync(outside), [], `${item.name}: nothing outside`);
  }
});

test("a damaged or cut snapshot is refused", async (t) => {
  const dir = tmp(t);
  const whole = tarOf([{ name: "./", type: "5" }, { name: "./file", type: "0", content: "content" }]);
  const cut = path.join(dir, "cut.tar");
  fs.writeFileSync(cut, whole.subarray(0, 700));
  fs.mkdirSync(path.join(dir, "a"));
  await assert.rejects(extractProjectTar(cut, path.join(dir, "a")), TarRefused);
  const damaged = Buffer.from(whole);
  damaged[0] = 0x41;
  fs.writeFileSync(path.join(dir, "damaged.tar"), damaged);
  fs.mkdirSync(path.join(dir, "b"));
  await assert.rejects(extractProjectTar(path.join(dir, "damaged.tar"), path.join(dir, "b")), /does not add up/);
});
