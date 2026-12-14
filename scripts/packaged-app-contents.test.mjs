import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import asar from "@electron/asar";
import mainBundle from "./main-bundle.cjs";

const rootDir = process.cwd();
const packagedApp = path.join(rootDir, "out", "AccordAgents-win32-x64", "resources", "app.asar");
const packagedNativePty = path.join(
  rootDir,
  "out",
  "AccordAgents-win32-x64",
  "resources",
  "app.asar.unpacked",
  "node_modules",
  "node-pty",
  "prebuilds",
  "win32-x64",
  "conpty.node"
);
const rendererTestBundle = path.join(
  rootDir,
  "dist",
  "renderer-tests",
  "renderer",
  "components",
  "chat",
  "chat-composer-mention-token.test.mjs"
);

// Only meaningful after `npm run package -- --platform=win32`; skipped when a
// different platform was packaged so this file can be run after any package.
test("packaged Windows application excludes generated renderer test bundles", (t) => {
  if (!existsSync(packagedApp)) {
    t.skip("no Windows package in out/");
    return;
  }
  assert.equal(existsSync(rendererTestBundle), true, "renderer test bundle should exist before packaging");

  const entries = asar.listPackage(packagedApp).map((entry) => entry.replaceAll("\\", "/"));
  const testEntries = entries.filter((entry) =>
    /\/dist\/(?:renderer-tests(?:-[^/]+)?|codex-approval-renderer-test)(?:\/|$)|\/(?:test|tests|__tests__)(?:\/|$)|\.test\.(?:[cm]?js)$/i.test(entry)
  );

  assert.deepEqual(testEntries, []);
  assert.equal(existsSync(packagedNativePty), true, "Windows package should unpack the native ConPTY module");

  // The Linux machine payload must NOT be in the asar: rsync copies real files
  // to a machine, and nothing inside an asar has a path on disk.
  const payloadEntries = entries.filter((entry) => /\/dist\/(?:machine|hub)(?:\/|$)/.test(entry));
  assert.deepEqual(payloadEntries, [], "the machine and hub programs must ship as loose resources, not inside the asar");
});

// Only meaningful after `npm run package -- --platform=darwin`. The terminal
// panel's host loads node-pty from real files and execs its spawn-helper: both
// must sit unpacked, the helper executable and signed with the app, or every
// terminal fails with "posix_spawnp failed".
test("packaged macOS application ships a working node-pty for the terminal panel", (t) => {
  const appDir = ["arm64", "x64"].map((arch) => path.join(rootDir, "out", `AccordAgents-darwin-${arch}`, "AccordAgents.app"))
    .find((candidate) => existsSync(candidate));
  if (!appDir) {
    t.skip("no macOS package in out/");
    return;
  }
  const resources = path.join(appDir, "Contents", "Resources");
  const prebuilds = path.join(resources, "app.asar.unpacked", "node_modules", "node-pty", "prebuilds");
  const dirs = readdirSync(prebuilds);
  assert.deepEqual(dirs.filter((dir) => !dir.startsWith("darwin-")), [], "only macOS prebuilds ship in a macOS package");
  for (const dir of dirs) {
    assert.equal(existsSync(path.join(prebuilds, dir, "pty.node")), true, `${dir}/pty.node`);
    const helper = path.join(prebuilds, dir, "spawn-helper");
    assert.equal(statSync(helper).mode & 0o111, 0o111, `${dir}/spawn-helper must be executable`);
  }
  const entries = asar.listPackage(path.join(resources, "app.asar")).map((entry) => entry.replaceAll("\\", "/"));
  assert.equal(entries.includes("/dist/main/main/terminal/terminalHost.js"), true, "terminal host entry point");
  assert.deepEqual(entries.filter((entry) => /\/node_modules\/node-pty\/(?:src|deps|third_party)(?:\/|$)/.test(entry)), []);
  execFileSync("codesign", ["--verify", "--strict", path.join(prebuilds, dirs[0], "spawn-helper")]);
});

// Every packaged application must be able to install a machine without a
// source checkout, so the runtime payload and its manifest ship as resources.
for (const resourcesDir of packagedResourceDirs()) {
  test(`${packageLabel(resourcesDir)} carries a complete machine payload`, () => {
    const payloadDir = path.join(resourcesDir, "machine");
    assert.equal(existsSync(payloadDir), true, `machine payload missing from ${resourcesDir}`);
    for (const required of ["accordagents-machine.cjs", "nativeProcessSupervisor.cjs", "package.json", "payload.json"]) {
      assert.equal(existsSync(path.join(payloadDir, required)), true, `machine payload is missing ${required}`);
    }
    const manifest = JSON.parse(readFileSync(path.join(payloadDir, "payload.json"), "utf8"));
    assert.equal(manifest.manifestVersion, 1);
    assert.ok(manifest.files.length > 0);
    for (const file of manifest.files) {
      const full = path.join(payloadDir, file.path);
      assert.equal(existsSync(full), true, `machine payload is missing ${file.path}`);
      const contents = readFileSync(full);
      assert.equal(contents.byteLength, file.bytes, `${file.path} was truncated on the way into the package`);
      assert.equal(createHash("sha256").update(contents).digest("hex"), file.sha256, `${file.path} does not match the build`);
    }
    // Packaging must not introduce a link the manifest does not describe:
    // `rsync -a` would copy it to the machine unverified.
    assert.deepEqual(nonRegularEntries(payloadDir), [], "the packaged payload must contain only regular files and directories");
    // The payload the app would install must be the version the app is.
    const appVersion = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8")).version;
    const payloadVersion = JSON.parse(readFileSync(path.join(payloadDir, "package.json"), "utf8")).version;
    assert.equal(payloadVersion, appVersion, "the packaged runtime payload is from a different build than the app");
    assert.equal(manifest.version, appVersion);
  });
}

// The app's main process is the bundle this checkout builds, and every
// require it and node-pty make resolves inside the package. A package made
// for another system than this one lacks that system's native node-pty files
// (forge.config.ts keeps only this system's; the Windows test above names
// it), so those are checked only for this system's packages.
for (const resourcesDir of packagedResourceDirs()) {
  test(`${packageLabel(resourcesDir)} runs the main-process bundle and resolves its requires inside the package`, async () => {
    const [, platform, arch] = packageLabel(resourcesDir).split("-");
    const problems = await mainBundle.packagedMainBundleProblems(resourcesDir, {
      repoRoot: rootDir, platform, arch, nativeFiles: platform === process.platform
    });
    assert.deepEqual(problems, []);
  });
}

// The User's own server is installed from the app the same way.
for (const resourcesDir of packagedResourceDirs()) {
  test(`${packageLabel(resourcesDir)} carries the hub program`, () => {
    const hubDir = path.join(resourcesDir, "hub");
    for (const required of ["accordagents-hub.cjs", "package.json"]) {
      assert.equal(existsSync(path.join(hubDir, required)), true, `hub program is missing ${required}`);
    }
    assert.deepEqual(nonRegularEntries(hubDir), [], "the packaged hub program must contain only regular files");
    const appVersion = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8")).version;
    assert.equal(JSON.parse(readFileSync(path.join(hubDir, "package.json"), "utf8")).version, appVersion, "the packaged hub program is from a different build than the app");
  });
}

function nonRegularEntries(dir, prefix = "") {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...nonRegularEntries(path.join(dir, entry.name), relative));
    else if (!entry.isFile()) found.push(relative);
  }
  return found;
}

function packageLabel(resourcesDir) {
  const relative = path.relative(path.join(rootDir, "out"), resourcesDir);
  return relative.split(path.sep)[0] ?? relative;
}

function packagedResourceDirs() {
  const outDir = path.join(rootDir, "out");
  if (!existsSync(outDir)) return [];
  const dirs = [];
  for (const entry of readdirSync(outDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("AccordAgents-")) continue;
    const base = path.join(outDir, entry.name);
    const macResources = path.join(base, "AccordAgents.app", "Contents", "Resources");
    const otherResources = path.join(base, "resources");
    if (existsSync(macResources)) dirs.push(macResources);
    else if (existsSync(otherResources)) dirs.push(otherResources);
  }
  return dirs;
}
