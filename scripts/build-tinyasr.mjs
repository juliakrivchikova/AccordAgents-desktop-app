// Builds the light speech-to-text engine: TinyASR's recognition library from
// its official source at a pinned commit, and our small program around it
// (native/tinyasr-engine/main.rs), into dist/tinyasr. The app ships it as a
// loose resource and runs it on the User's own Mac; the models are downloaded
// later, when she picks TinyASR.
//
// Like build-whisper.mjs: only macOS builds it, a checkout that cannot (no
// rustc, offline) leaves it out with a warning, and a release build (CI, or
// ACCORDAGENTS_REQUIRE_TINYASR=1) fails instead.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findRustc } from "./build-gemini-mcp-proxy.mjs";

const TINYASR_REPO = "https://github.com/dkaraush/tinyasr.git";
const TINYASR_COMMIT = "c2e03f26442ab2e4b9e14c3919a85eede2f86d84";
const TARGET = "aarch64-apple-darwin";
const RUSTC_FLAGS = [
  "--edition=2024",
  "--target", TARGET,
  "-C", "opt-level=3",
  "-C", "codegen-units=1",
  "-C", "panic=abort",
  "-C", "lto=thin"
];
const MACOS_TARGET = "13.0";
const SELF_CHECK_TOKEN = "accordagents-tinyasr ok";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const programSource = path.join(repoRoot, "native", "tinyasr-engine", "main.rs");
const ENGINE = "accordagents-tinyasr";
// Beside the program: the library's Apache 2.0 license goes with every copy.
const LICENSE = "LICENSE";
const STAMP = `${ENGINE}.stamp`;
const outputDir = path.join(repoRoot, "dist", "tinyasr");
// Kept outside dist so `make clean` does not cost a rebuild.
const cacheDir = path.join(repoRoot, "node_modules", ".cache", "accordagents-tinyasr");
const required = process.env.CI === "true" || process.env.ACCORDAGENTS_REQUIRE_TINYASR === "1";

function log(message) {
  console.log(`[build-tinyasr] ${message}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-40).join("\n");
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}\n${output}`);
  }
  return result.stdout.trim();
}

/** Whether a folder holds this very build, and its program starts. */
async function isCurrent(dir, stamp) {
  const files = [ENGINE, LICENSE, STAMP].map((name) => path.join(dir, name));
  if (!files.every((file) => existsSync(file)) || (await readFile(files[2], "utf8")).trim() !== stamp) return false;
  const check = spawnSync(files[0], ["--self-check"], { encoding: "utf8", timeout: 10_000 });
  return check.status === 0 && check.stdout.trim() === SELF_CHECK_TOKEN;
}

async function copyBuild(from, to) {
  await rm(to, { recursive: true, force: true });
  await mkdir(to, { recursive: true });
  // The stamp goes last: it exists only beside a whole build.
  for (const name of [ENGINE, LICENSE, STAMP]) await copyFile(path.join(from, name), path.join(to, name));
}

/** The library's source without its models, which are over a gigabyte. */
function fetchSource(sourceDir) {
  const git = (...args) => run("git", ["-C", sourceDir, "-c", "advice.detachedHead=false", ...args]);
  run("git", ["init", "--quiet", sourceDir]);
  git("remote", "add", "origin", TINYASR_REPO);
  git("sparse-checkout", "set", "--no-cone", "/src/", `/${LICENSE}`);
  git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", TINYASR_COMMIT);
  git("checkout", "--quiet", TINYASR_COMMIT);
}

async function main() {
  if (process.platform !== "darwin") {
    log(`skipped: speech to text is built for macOS only (this is ${process.platform})`);
    return;
  }
  const source = createHash("sha256").update(await readFile(programSource)).digest("hex").slice(0, 12);
  const stamp = `${ENGINE} ${TINYASR_COMMIT} main-${source} macos-${MACOS_TARGET} ${RUSTC_FLAGS.join(" ")}`;
  if (await isCurrent(outputDir, stamp)) {
    log("up to date");
    return;
  }
  const buildDir = path.join(cacheDir, "build");
  if (await isCurrent(buildDir, stamp)) {
    await copyBuild(buildDir, outputDir);
    log("copied the cached build");
    return;
  }
  // Whatever happens next, an older build's program never ships as this one.
  await rm(outputDir, { recursive: true, force: true });
  const rustc = findRustc();
  if (!rustc) throw new Error("rustc was not found. Install Rust (https://rustup.rs) and build again.");

  await rm(cacheDir, { recursive: true, force: true });
  const sourceDir = path.join(cacheDir, "source");
  await mkdir(sourceDir, { recursive: true });
  await mkdir(buildDir, { recursive: true });
  log(`fetching TinyASR ${TINYASR_COMMIT.slice(0, 7)}`);
  fetchSource(sourceDir);
  log(`building ${ENGINE}`);
  const compile = (...args) => run(rustc.command, [...args, ...RUSTC_FLAGS], { env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: MACOS_TARGET } });
  const library = path.join(sourceDir, "libtinyasr.rlib");
  const program = path.join(buildDir, ENGINE);
  compile(path.join(sourceDir, "src", "lib.rs"), "--crate-name", "tinyasr", "--crate-type", "rlib", "--cfg", 'feature="std"', "--cap-lints", "allow", "-o", library);
  compile(programSource, "--crate-name", "accordagents_tinyasr", "--extern", `tinyasr=${library}`, "-C", "strip=symbols", "-o", program);
  await chmod(program, 0o755);
  await copyFile(path.join(sourceDir, LICENSE), path.join(buildDir, LICENSE));
  await writeFile(path.join(buildDir, STAMP), `${stamp}\n`);
  await rm(sourceDir, { recursive: true, force: true });
  if (!await isCurrent(buildDir, stamp)) throw new Error("the built program failed its self-check.");
  await copyBuild(buildDir, outputDir);
  log("built into dist/tinyasr");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  if (!required) {
    console.warn(`[build-tinyasr] WARNING: the light speech model is left out of this build: ${message}`);
    return;
  }
  console.error(`[build-tinyasr] ${message}`);
  process.exit(1);
});
