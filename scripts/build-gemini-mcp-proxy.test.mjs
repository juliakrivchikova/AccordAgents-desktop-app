// The native proxy's build keeps only a verified binary in dist: a build that
// is skipped or fails removes the old one, and a release build fails instead.
// It runs here from a copy of the repository layout, with a stand-in rustc
// (a shell script) that writes a stand-in proxy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { rustcFlags, rustTarget } from "./build-gemini-mcp-proxy.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POSIX_ONLY = process.platform === "win32" ? "the stand-in rustc is a shell script" : false;
const binaryName = process.platform === "win32" ? "accordagents-gemini-mcp-proxy.exe" : "accordagents-gemini-mcp-proxy";
const FAKE_RUSTC = `#!/bin/sh
if [ "$1" = "-vV" ]; then
  echo "rustc 0.0.0-stand-in (test)"
  echo "host: test"
  exit 0
fi
out=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then out="$arg"; fi
  prev="$arg"
done
echo "$*" >> "$FAKE_RUSTC_LOG"
if [ "$FAKE_RUSTC_FAIL" = "1" ]; then echo "error: stand-in failure" >&2; exit 1; fi
printf '#!/bin/sh\\necho "%s"\\n' "$FAKE_PROXY_ANSWER" > "$out"
`;

async function checkout(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "accordagents-proxy-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "native", "gemini-mcp-proxy"), { recursive: true });
  await mkdir(path.join(root, "bin"), { recursive: true });
  await copyFile(path.join(repoRoot, "scripts", "build-gemini-mcp-proxy.mjs"), path.join(root, "scripts", "build-gemini-mcp-proxy.mjs"));
  await copyFile(path.join(repoRoot, "native", "gemini-mcp-proxy", "main.rs"), path.join(root, "native", "gemini-mcp-proxy", "main.rs"));
  const rustc = path.join(root, "bin", "rustc");
  await writeFile(rustc, FAKE_RUSTC);
  await chmod(rustc, 0o755);
  const outDir = path.join(root, "dist", "gemini-mcp-proxy");
  return {
    root,
    rustc,
    log: path.join(root, "rustc.log"),
    outDir,
    binary: path.join(outDir, binaryName),
    stamp: path.join(outDir, `${binaryName}.stamp`)
  };
}

async function writeStaleBuild(repo) {
  await mkdir(repo.outDir, { recursive: true });
  await writeFile(repo.binary, "#!/bin/sh\necho stale\n");
  await writeFile(repo.stamp, "{\"source\":\"old\"}\n");
}

function build(repo, env) {
  const base = { ...process.env };
  for (const name of ["CI", "ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY", "RUSTC"]) delete base[name];
  return spawnSync(process.execPath, [path.join(repo.root, "scripts", "build-gemini-mcp-proxy.mjs")], {
    encoding: "utf8",
    env: { ...base, FAKE_RUSTC_LOG: repo.log, FAKE_PROXY_ANSWER: "accordagents-gemini-mcp-proxy ok", ...env }
  });
}

async function compileCount(repo) {
  return existsSync(repo.log) ? (await readFile(repo.log, "utf8")).split("\n").filter(Boolean).length : 0;
}

test("rustcFlags: a Windows build links the C runtime in; the target is always explicit", () => {
  assert.equal(rustTarget("win32", "x64"), "x86_64-pc-windows-msvc");
  assert.equal(rustTarget("darwin", "arm64"), "aarch64-apple-darwin");
  assert.equal(rustTarget("freebsd", "x64"), undefined);
  const windows = rustcFlags("x86_64-pc-windows-msvc");
  assert.equal(windows[windows.indexOf("target-feature=+crt-static") - 1], "-C");
  assert.equal(windows[windows.indexOf("--target") + 1], "x86_64-pc-windows-msvc");
  assert.equal(rustcFlags("aarch64-apple-darwin").some((flag) => flag.includes("crt-static")), false);
});

test("a verified build is stamped with its source, rustc, platform, arch and flags, and reused until one changes", { skip: POSIX_ONLY }, async (t) => {
  const repo = await checkout(t);
  await writeStaleBuild(repo);
  const first = build(repo, { RUSTC: repo.rustc });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(spawnSync(repo.binary, ["--self-check"], { encoding: "utf8" }).stdout.trim(), "accordagents-gemini-mcp-proxy ok");
  const stamp = JSON.parse(await readFile(repo.stamp, "utf8"));
  const source = await readFile(path.join(repo.root, "native", "gemini-mcp-proxy", "main.rs"));
  assert.equal(stamp.source, createHash("sha256").update(source).digest("hex"));
  assert.equal(stamp.rustc, "rustc 0.0.0-stand-in (test); host: test");
  assert.equal(stamp.platform, process.platform);
  assert.equal(stamp.arch, process.arch);
  assert.deepEqual(stamp.flags, rustcFlags(rustTarget(process.platform, process.arch)));
  // Compiled outside dist: nothing rustc leaves beside it is packaged.
  const [compileArgs] = (await readFile(repo.log, "utf8")).split("\n");
  assert.equal(compileArgs.includes(repo.outDir), false, compileArgs);

  const again = build(repo, { RUSTC: repo.rustc });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /up to date/);
  assert.equal(await compileCount(repo), 1);

  await writeFile(path.join(repo.root, "native", "gemini-mcp-proxy", "main.rs"), `${source}\n// changed\n`);
  assert.equal(build(repo, { RUSTC: repo.rustc }).status, 0);
  assert.equal(await compileCount(repo), 2);
});

test("a built proxy that fails its self-check, or a failed compile, leaves no binary and no stamp", { skip: POSIX_ONLY }, async (t) => {
  for (const env of [{ FAKE_PROXY_ANSWER: "not the token" }, { FAKE_RUSTC_FAIL: "1" }]) {
    const repo = await checkout(t);
    await writeStaleBuild(repo);
    const everyday = build(repo, { RUSTC: repo.rustc, ...env });
    assert.equal(everyday.status, 0, everyday.stderr);
    assert.match(everyday.stderr, /WARNING: the native Antigravity MCP proxy is left out of this build/);
    assert.equal(existsSync(repo.outDir), false);

    await writeStaleBuild(repo);
    const release = build(repo, { RUSTC: repo.rustc, ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY: "1", ...env });
    assert.equal(release.status, 1, release.stderr);
    assert.equal(existsSync(repo.outDir), false);
  }
});

test("without rustc the old binary and stamp are removed; a release build fails", { skip: POSIX_ONLY }, async (t) => {
  const elsewhere = ["/opt/homebrew/bin/rustc", "/usr/local/bin/rustc", "/usr/bin/rustc", "/bin/rustc"].filter((candidate) => existsSync(candidate));
  if (elsewhere.length > 0) {
    t.skip(`rustc is installed at ${elsewhere.join(", ")}`);
    return;
  }
  const repo = await checkout(t);
  const withoutRustc = { PATH: "/usr/bin:/bin", HOME: repo.root };
  await writeStaleBuild(repo);
  const everyday = build(repo, withoutRustc);
  assert.equal(everyday.status, 0, everyday.stderr);
  assert.match(everyday.stderr, /rustc was not found/);
  assert.equal(existsSync(repo.outDir), false);

  await writeStaleBuild(repo);
  const release = build(repo, { ...withoutRustc, CI: "true" });
  assert.equal(release.status, 1);
  assert.match(release.stderr, /rustc was not found/);
  assert.equal(existsSync(repo.outDir), false);
});
