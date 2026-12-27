import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createPackage } from "@electron/asar";
import { execFileSync } from "node:child_process";
import { headHasReleaseTag, readBuildInfo, verifyReleaseBuildInfo, verifyRuntimeArchive, verifyUpdaterZip } from "./packaging-boundary.mjs";

const root = process.cwd();
const require = createRequire(path.join(root, "forge.config.ts"));
const { userPathFilter, populateIgnoredPaths } = require("@electron/packager/dist/copy-filter.js");
const mainBundle = require("./scripts/main-bundle.cjs");
const source = await readFile(path.join(root, "forge.config.ts"), "utf8");

function forgeConfigFor(platform, dirname = root) {
  const module = { exports: {} };
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, require, __dirname: dirname,
    process: { platform, env: {} }
  });
  return module.exports.default;
}

function configFor(platform) {
  return forgeConfigFor(platform).packagerConfig;
}

/** A checkout with a source file for every bundle entry (the terminal host
 *  requires node-pty, as the real one does) and the copied directories. */
async function writeBundleSources(checkout) {
  for (const entry of mainBundle.MAIN_BUNDLE_ENTRIES) {
    const file = path.join(checkout, entry.source);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, entry.output === "main/terminal/terminalHost.js" ? "require(\"node-pty\");\n" : `export const entry = ${JSON.stringify(entry.output)};\n`);
  }
  await mkdir(path.join(checkout, "src/main/prompts"), { recursive: true });
  await mkdir(path.join(checkout, "src/main/appSkills/accord"), { recursive: true });
  await writeFile(path.join(checkout, "src/main/prompts/example.md"), "prompt");
  await writeFile(path.join(checkout, "src/main/appSkills/accord/SKILL.md"), "skill");
}

test("packaging stamps whether the build is made from its release tag", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "accord-release-stamp-"));
  try {
    const checkout = path.join(temporary, "checkout");
    const buildPath = path.join(temporary, "build");
    await mkdir(checkout);
    await writeBundleSources(checkout);
    await mainBundle.writeMainBundle(checkout);
    await mkdir(path.join(buildPath, "dist", "main"), { recursive: true });
    await writeFile(path.join(buildPath, "package.json"), JSON.stringify({ version: "1.2.3" }));
    let packed = 0;
    const stampOf = async (dirname) => {
      await forgeConfigFor("darwin", dirname).hooks.packageAfterCopy({}, buildPath, "39.0.0", "darwin", "arm64");
      // What the hook writes is what the release check reads. (A new archive
      // each time: the asar module keeps each archive's index once read.)
      packed += 1;
      const asar = path.join(temporary, `stamped-${packed}.asar`);
      await createPackage(buildPath, asar);
      const stamp = JSON.parse(await readFile(path.join(buildPath, "dist", "main", "build-info.json"), "utf8"));
      assert.deepEqual(readBuildInfo(asar), stamp);
      return stamp;
    };
    // Outside a git checkout nothing can be told, and nothing is recorded.
    assert.deepEqual(await stampOf(checkout), {});
    const git = (...args) => execFileSync("git", [
      "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args
    ], { cwd: checkout, stdio: "pipe" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "one");
    assert.deepEqual(await stampOf(checkout), { fromReleaseTag: false }, "an untagged commit");
    git("tag", "v1.2.2");
    git("tag", "discussion-1.2.3");
    assert.deepEqual(await stampOf(checkout), { fromReleaseTag: false }, "another version's tag");
    assert.equal(headHasReleaseTag(checkout, "1.2.3"), false);
    git("tag", "-a", "v1.2.3", "-m", "release");
    assert.deepEqual(await stampOf(checkout), { fromReleaseTag: true }, "an annotated release tag");
    assert.equal(headHasReleaseTag(checkout, "1.2.3"), true);
    git("commit", "-q", "--allow-empty", "-m", "two");
    assert.deepEqual(await stampOf(checkout), { fromReleaseTag: false }, "a commit after the release");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the package step ships only a fresh and complete main-process bundle", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "accord-main-bundle-"));
  try {
    const checkout = path.join(temporary, "checkout");
    const target = path.join(temporary, "build", "dist", "main");
    await writeBundleSources(checkout);
    const install = () => mainBundle.installMainBundle(checkout, target);
    await assert.rejects(install(), /bundle dist\/main-bundle is missing/);

    const { files, sourcemaps } = await mainBundle.writeMainBundle(checkout);
    assert.deepEqual([...files.keys()].filter((file) => file.endsWith(".map")), [], "no source map inside the bundle");
    assert.deepEqual([...sourcemaps.keys()], ["main/main.js.map"]);
    assert.equal(await readFile(path.join(checkout, "dist/main-bundle-sourcemaps/main/main.js.map"), "utf8") !== "", true);
    await mkdir(path.join(target, "main", "services"), { recursive: true });
    await writeFile(path.join(target, "main", "services", "appUpdater.js"), "tsc output");
    await install();
    for (const entry of mainBundle.MAIN_BUNDLE_ENTRIES) {
      assert.equal((await readFile(path.join(target, entry.output))).equals(files.get(entry.output)), true, entry.output);
    }
    assert.equal(await readFile(path.join(target, "main/appSkills/accord/SKILL.md"), "utf8"), "skill");
    await assert.rejects(readFile(path.join(target, "main/services/appUpdater.js")), { code: "ENOENT" }, "tsc's output is replaced");

    await writeFile(path.join(checkout, "src/main/services/geminiMcpProxy.ts"), "export const changed = true;\n");
    await assert.rejects(install(), /stale: the sources now build main\/services\/geminiMcpProxy\.js/);
    await writeFile(path.join(checkout, "src/main/prompts/example.md"), "edited prompt");
    await assert.rejects(install(), /stale: the sources now build .*main\/prompts\/example\.md/);

    await mainBundle.writeMainBundle(checkout);
    await rm(path.join(checkout, "dist/main-bundle/main/terminal/terminalHost.js"));
    await assert.rejects(install(), /incomplete: main\/terminal\/terminalHost\.js/);

    await mainBundle.writeMainBundle(checkout);
    await writeFile(path.join(checkout, "dist/main-bundle/main/old.js"), "left from another build");
    await assert.rejects(install(), /files its build does not make: main\/old\.js/);
    await mainBundle.writeMainBundle(checkout);
    await assert.doesNotReject(install());
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a release refuses a packaged main process that is not the bundle or cannot load", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "accord-packaged-bundle-"));
  try {
    const checkout = path.join(temporary, "checkout");
    await writeBundleSources(checkout);
    const { files } = await mainBundle.writeMainBundle(checkout);
    const nativeFile = "node_modules/node-pty/prebuilds/test-arch/pty.node";
    await mkdir(path.dirname(path.join(checkout, nativeFile)), { recursive: true });
    await writeFile(path.join(checkout, nativeFile), "native");
    let packed = 0;
    const problemsOf = async (change = async () => undefined, options = {}) => {
      packed += 1;
      const input = path.join(temporary, `input-${packed}`);
      await cp(path.join(checkout, "dist/main-bundle"), path.join(input, "dist/main"), { recursive: true });
      const fixture = {
        "package.json": JSON.stringify({ version: "1.2.3" }),
        "dist/main/build-info.json": "{}",
        "node_modules/node-pty/package.json": JSON.stringify({ main: "./lib/index.js" }),
        "node_modules/node-pty/lib/index.js": "require(\"./utils\"); require(\"path\");",
        "node_modules/node-pty/lib/utils.js": "module.exports = {};"
      };
      for (const [file, text] of Object.entries(fixture)) {
        await mkdir(path.dirname(path.join(input, file)), { recursive: true });
        await writeFile(path.join(input, file), text);
      }
      const resources = path.join(temporary, `resources-${packed}`);
      await change(input, resources);
      await mkdir(resources, { recursive: true });
      await createPackage(input, path.join(resources, "app.asar"));
      return mainBundle.packagedMainBundleProblems(resources, { repoRoot: checkout, nativeFiles: false, ...options });
    };
    assert.deepEqual(await problemsOf(), []);
    assert.match((await problemsOf(async (input) => {
      await writeFile(path.join(input, "dist/main/main/services/appUpdater.js"), "tsc output");
    })).join("\n"), /dist\/main holds files that are not the bundle's: \/dist\/main\/main\/services\/appUpdater\.js/);
    assert.match((await problemsOf(async (input) => {
      await writeFile(path.join(input, "dist/main/main/main.js"), `${files.get("main/main.js")}\n// older`);
    })).join("\n"), /\/dist\/main\/main\/main\.js is not what the sources build now/);
    assert.match((await problemsOf(async (input) => {
      await rm(path.join(input, "dist/main/preload/index.js"));
    })).join("\n"), /\/dist\/main\/preload\/index\.js is missing/);
    assert.match((await problemsOf(async (input) => {
      await mkdir(path.join(input, "node_modules/ws"), { recursive: true });
      await writeFile(path.join(input, "node_modules/ws/package.json"), "{}");
    })).join("\n"), /packages the app does not load: ws/);
    assert.match((await problemsOf(async (input) => {
      await writeFile(path.join(input, "node_modules/node-pty/lib/utils.js"), "require(\"./conout\");");
    })).join("\n"), /\/node_modules\/node-pty\/lib\/utils\.js requires \.\/conout, which is not in the package/);
    assert.match((await problemsOf(async (input) => {
      await rm(path.join(input, "node_modules"), { recursive: true });
    })).join("\n"), /\/dist\/main\/main\/terminal\/terminalHost\.js requires node-pty, which is not in the package/);
    const native = { nativeFiles: true, platform: "test", arch: "arch" };
    assert.match((await problemsOf(undefined, native)).join("\n"), /prebuilds\/test-arch\/pty\.node is not unpacked beside the asar/);
    assert.deepEqual(await problemsOf(async (_input, resources) => {
      await mkdir(path.join(resources, "app.asar.unpacked/node_modules/node-pty/prebuilds/test-arch"), { recursive: true });
      await writeFile(path.join(resources, "app.asar.unpacked/node_modules/node-pty/prebuilds/test-arch/pty.node"), "native");
    }, native), []);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a release refuses an app not stamped as built from its tag", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "accord-release-stamp-check-"));
  try {
    const archive = async (name, stamp, version = "1.2.3") => {
      const input = path.join(temporary, name);
      await mkdir(path.join(input, "dist", "main"), { recursive: true });
      await writeFile(path.join(input, "package.json"), JSON.stringify({ version }));
      if (stamp !== undefined) await writeFile(path.join(input, "dist", "main", "build-info.json"), stamp);
      const asar = path.join(temporary, `${name}.asar`);
      await createPackage(input, asar);
      return asar;
    };
    const released = await archive("released", JSON.stringify({ fromReleaseTag: true }));
    assert.deepEqual(readBuildInfo(released), { fromReleaseTag: true });
    assert.doesNotThrow(() => verifyReleaseBuildInfo(released, "v1.2.3"));
    assert.doesNotThrow(() => verifyReleaseBuildInfo(released, "v1.2.3"));
    const beta = await archive("beta", JSON.stringify({ fromReleaseTag: true }), "1.2.4-beta.7");
    assert.doesNotThrow(() => verifyReleaseBuildInfo(beta, "v1.2.4-beta.7"));
    for (const [name, stamp] of [["untagged", JSON.stringify({ fromReleaseTag: false })], ["unknown", "{}"], ["broken", "{"], ["missing", undefined]]) {
      const asar = await archive(name, stamp);
      assert.throws(() => verifyReleaseBuildInfo(asar, "v1.2.3"), /not stamped.*team device/, name);
    }
    // A version the app would not count as a release.
    const odd = await archive("odd", JSON.stringify({ fromReleaseTag: true }), "1.2.3-rc.1");
    assert.throws(() => verifyReleaseBuildInfo(odd, "v1.2.3-rc.1"), /does not count as a release/);
    assert.throws(() => verifyReleaseBuildInfo(path.join(temporary, "nowhere.asar"), "v1.2.3"), /was not found/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("release checks reject contaminated archives and oversized update downloads", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "accord-release-boundary-"));
  try {
    const input = path.join(temporary, "input");
    for (const file of ["package.json", "dist/main/main/launcher.js", "dist/main/preload/index.js", "dist/main/preload/browserPage.js", "dist/renderer/index.html"]) {
      await mkdir(path.dirname(path.join(input, file)), { recursive: true });
      await writeFile(path.join(input, file), "fixture");
    }
    const clean = path.join(temporary, "clean.asar");
    await createPackage(input, clean);
    assert.doesNotThrow(() => verifyRuntimeArchive(clean));
    await mkdir(path.join(input, ".scratch"));
    await writeFile(path.join(input, ".scratch/chat.sqlite3"), "private fixture");
    const contaminated = path.join(temporary, "contaminated.asar");
    await createPackage(input, contaminated);
    assert.throws(() => verifyRuntimeArchive(contaminated), /non-runtime files/);
    await rm(path.join(input, ".scratch"), { recursive: true });
    await rm(path.join(input, "dist/main/preload/index.js"));
    const incomplete = path.join(temporary, "incomplete.asar");
    await createPackage(input, incomplete);
    assert.throws(() => verifyRuntimeArchive(incomplete), /missing.*preload/);
    const zip = path.join(temporary, "update.zip");
    await writeFile(zip, "fixture");
    await truncate(zip, 1024 ** 3 - 1);
    assert.doesNotThrow(() => verifyUpdaterZip(zip));
    await truncate(zip, 1024 ** 3);
    assert.throws(() => verifyUpdaterZip(zip), /smaller than 1 GiB/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

for (const platform of ["darwin", "win32"]) {
  test(`${platform} packaging copies runtime files without workspace data`, async () => {
    const temporary = await mkdtemp(path.join(os.tmpdir(), "accord-packaging-boundary-"));
    try {
      const input = path.join(temporary, "input");
      const output = path.join(temporary, "output");
      const runtime = [
        "package.json", "dist/main/main/launcher.js", "dist/main/preload/index.js", "dist/main/preload/browserPage.js",
        "dist/main/main/appSkills/accord/SKILL.md", "dist/renderer/index.html",
        "dist/renderer/assets/app.js", "node_modules/update-electron-app/dist/index.js",
        "node_modules/example/lib/index.js", "node_modules/example/assets/icon.png",
        "node_modules/@scope/example/package.json"
      ];
      const workspace = [
        ".scratch/corpus.sqlite3", ".worktrees/task/out/Nested.app/app.asar",
        ".worktrees/task/node_modules/electron/binary", ".qa-user-data/settings.json",
        ".env.local", ".env.production", "future-local-folder/private.txt",
        "dist-backup/chat.sqlite3", "node_modules-backup/data", "package.json.bak",
        "docs/example.md", "assets/icon.icns", "src/main/main.ts",
        "dist/renderer-tests/example.js", "dist/main/main/services/chat.test.js", "dist/phone-tests/example.js",
        "dist/main-bundle/main/main.js", "dist/main-bundle-sourcemaps/main/main.js.map"
      ];
      const nodePty = [
        "node_modules/node-pty/package.json", "node_modules/node-pty/lib/index.js",
        "node_modules/node-pty/prebuilds/darwin-arm64/pty.node", "node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper",
        "node_modules/node-pty/prebuilds/win32-x64/conpty.node", "node_modules/node-pty/src/unix/pty.cc",
        "node_modules/node-pty/deps/winpty/README.md", "node_modules/node-pty/binding.gyp"
      ];
      for (const file of [...runtime, ...workspace, ...nodePty]) {
        await mkdir(path.dirname(path.join(input, file)), { recursive: true });
        await writeFile(path.join(input, file), "fixture");
      }
      const options = { ...configFor(platform), dir: input, out: output, prune: false };
      populateIgnoredPaths(options);
      await cp(input, output, { recursive: true, filter: userPathFilter(options) });
      for (const file of runtime) {
        assert.equal(await readFile(path.join(output, file), "utf8"), "fixture", file);
      }
      for (const file of workspace) {
        await assert.rejects(readFile(path.join(output, file)), { code: "ENOENT" }, file);
      }
      assert.deepEqual((await readdir(output)).sort(), ["dist", "node_modules", "package.json"]);
      if (platform === "win32") {
        assert.equal(await readFile(path.join(output, "node_modules/node-pty/package.json"), "utf8"), "fixture");
      } else {
        // The terminal panel ships node-pty on macOS: its own prebuilds only,
        // without the Windows binaries or the sources.
        for (const file of nodePty.slice(0, 4)) {
          assert.equal(await readFile(path.join(output, file), "utf8"), "fixture", file);
        }
        for (const file of nodePty.slice(4)) {
          await assert.rejects(readFile(path.join(output, file)), { code: "ENOENT" }, file);
        }
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
}
