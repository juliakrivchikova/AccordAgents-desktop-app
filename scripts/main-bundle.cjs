// The desktop's main-process code as it ships. Each file the app starts from
// (its main process, the helpers it starts as their own processes or threads,
// the preloads) is one esbuild bundle in dist/main-bundle, and the
// package step puts that directory into the app as dist/main in place of
// tsc's output (forge.config.ts). `npm run build:main` keeps tsc's output for
// the tests.
//
// A release must never ship a bundle that is missing, older than the sources
// or short of an entry: the package step and the release check build the
// bundle again in memory and compare it byte for byte.
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const { cp, mkdir, rm, writeFile } = require("node:fs/promises");
const { isBuiltin } = require("node:module");
const path = require("node:path");

const BUNDLE_DIR = path.join("dist", "main-bundle");
// Outside the bundle, so it never enters the app; the package step puts it
// next to the packaged app (forge.config.ts).
const SOURCEMAP_DIR = path.join("dist", "main-bundle-sourcemaps");
// Written into the packaged dist/main by the package step, after the bundle.
const PACKAGED_EXTRA_FILES = ["build-info.json"];

const MAIN_BUNDLE_ENTRIES = [
  // The launcher only dispatches: each mode loads its own bundle, so the
  // helpers never load the desktop's main process.
  {
    source: "src/main/launcher.ts",
    output: "main/launcher.js",
    external: ["./main", "./services/nativeProcessSupervisor", "./services/geminiMcpProxy"]
  },
  { source: "src/main/main.ts", output: "main/main.js", sourcemap: true },
  { source: "src/main/services/nativeProcessSupervisor.ts", output: "main/services/nativeProcessSupervisor.js" },
  // agy's MCP bridge when the app has no native one: the app runs itself with
  // --accordagents-gemini-mcp-proxy.
  { source: "src/main/services/geminiMcpProxy.ts", output: "main/services/geminiMcpProxy.js" },
  { source: "src/main/terminal/terminalHost.ts", output: "main/terminal/terminalHost.js" },
  { source: "src/main/services/projectTree/filterWorker.ts", output: "main/services/projectTree/filterWorker.js" },
  { source: "src/preload/index.ts", output: "preload/index.js" },
  { source: "src/preload/browserPage.ts", output: "preload/browserPage.js" }
];

const COPIED_DIRECTORIES = [
  { source: "src/main/prompts", output: "main/prompts" },
  { source: "src/main/appSkills", output: "main/appSkills" }
];

// The packages the app still loads from node_modules: node-pty is native.
// Everything else is inside the bundle, and the package keeps no other
// package.
const RUNTIME_PACKAGES = ["node-pty"];
// ws loads these only to speed itself up, inside try/catch.
const OPTIONAL_PACKAGES = ["bufferutil", "utf-8-validate"];
const EXTERNAL_PACKAGES = ["electron", ...RUNTIME_PACKAGES, ...OPTIONAL_PACKAGES];
// Required where a failure is expected and handled: @sentry/electron looks
// for its own preload this way, and the app reports through its protocol
// instead (IPCMode.Protocol in src/main/services/crashReporting.ts).
const OPTIONAL_REQUIRES = ["../../preload/default.js"];
// What runs from a native package: loaded or executed from a real file, so it
// must sit unpacked beside the asar.
const NATIVE_FILE_PATTERN = /(?:\.node|\.dll|\.exe|\/spawn-helper)$/;

function toPosix(relative) {
  return relative.split(path.sep).join("/");
}

function listFiles(dir, prefix = "") {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(path.join(dir, entry.name), relative));
    else files.push(relative);
  }
  return files.sort();
}

/** What an output still requires when it runs (the inputs' own lists also
 *  name imports TypeScript drops). */
function externalImports(metafile) {
  const found = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const imported of output.imports ?? []) {
      if (imported.external) found.add(imported.path);
    }
  }
  return [...found].sort();
}

/**
 * The bundle the sources in `repoRoot` build now, in memory: every file of
 * dist/main-bundle (relative POSIX path to contents), the source maps that
 * stay outside it, and what each entry still requires at run time.
 */
async function buildMainBundleContents(repoRoot) {
  const { build } = require("esbuild");
  const files = new Map();
  const sourcemaps = new Map();
  const externals = new Map();
  const results = await Promise.all(MAIN_BUNDLE_ENTRIES.map(async (entry) => {
    const outfile = path.join(repoRoot, BUNDLE_DIR, entry.output);
    const result = await build({
      absWorkingDir: repoRoot,
      entryPoints: [path.join(repoRoot, entry.source)],
      outfile,
      bundle: true,
      format: "cjs",
      platform: "node",
      target: ["node20"],
      external: [...EXTERNAL_PACKAGES, ...(entry.external ?? [])],
      sourcemap: entry.sourcemap ? "external" : false,
      // import() becomes require(), as in tsc's CommonJS output the tests
      // run: a real import() would load node-pty through the ESM loader.
      supported: { "dynamic-import": false },
      metafile: true,
      write: false,
      logLevel: "warning"
    });
    return { entry, outfile, result };
  }));
  for (const { entry, outfile, result } of results) {
    for (const file of result.outputFiles) {
      if (file.path === outfile) files.set(entry.output, Buffer.from(file.contents));
      else if (file.path === `${outfile}.map`) sourcemaps.set(`${entry.output}.map`, Buffer.from(file.contents));
      else throw new Error(`esbuild wrote an unexpected file for ${entry.source}: ${file.path}`);
    }
    if (!files.has(entry.output)) throw new Error(`esbuild wrote nothing for ${entry.source}.`);
    externals.set(entry.output, externalImports(result.metafile));
  }
  for (const directory of COPIED_DIRECTORIES) {
    const source = path.join(repoRoot, directory.source);
    for (const file of listFiles(source)) {
      files.set(`${directory.output}/${file}`, readFileSync(path.join(source, file)));
    }
  }
  return { files, sourcemaps, externals };
}

/** Builds dist/main-bundle from a clean directory. */
async function writeMainBundle(repoRoot) {
  const contents = await buildMainBundleContents(repoRoot);
  for (const [dir, written] of [[BUNDLE_DIR, contents.files], [SOURCEMAP_DIR, contents.sourcemaps]]) {
    const root = path.join(repoRoot, dir);
    await rm(root, { recursive: true, force: true });
    for (const [relative, data] of written) {
      const target = path.join(root, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, data);
    }
  }
  return contents;
}

/**
 * Throws unless dist/main-bundle is exactly what the sources build now: no
 * file missing, none older than its sources, none left over from another
 * build.
 */
async function verifyMainBundle(repoRoot) {
  const bundleDir = path.join(repoRoot, BUNDLE_DIR);
  const rebuild = "Run `npm run build:main-bundle` (part of `npm run build`) before packaging.";
  if (!existsSync(bundleDir)) {
    throw new Error(`The main-process bundle ${toPosix(BUNDLE_DIR)} is missing. ${rebuild}`);
  }
  const expected = await buildMainBundleContents(repoRoot);
  const present = new Set(listFiles(bundleDir));
  const missing = [...expected.files.keys()].filter((file) => !present.has(file));
  if (missing.length > 0) {
    throw new Error(`The main-process bundle is incomplete: ${missing.slice(0, 10).join(", ")} missing from ${toPosix(BUNDLE_DIR)}. ${rebuild}`);
  }
  const stale = [...expected.files].filter(([file, data]) => !readFileSync(path.join(bundleDir, file)).equals(data)).map(([file]) => file);
  if (stale.length > 0) {
    throw new Error(`The main-process bundle is stale: the sources now build ${stale.slice(0, 10).join(", ")} differently from ${toPosix(BUNDLE_DIR)}. ${rebuild}`);
  }
  const leftover = [...present].filter((file) => !expected.files.has(file));
  if (leftover.length > 0) {
    throw new Error(`The main-process bundle has files its build does not make: ${leftover.slice(0, 10).join(", ")}. ${rebuild}`);
  }
  return expected;
}

/** The package step: checks the bundle, then puts it where the app loads its
 *  main process from, in place of tsc's output. */
async function installMainBundle(repoRoot, targetMainDir) {
  await verifyMainBundle(repoRoot);
  await rm(targetMainDir, { recursive: true, force: true });
  await cp(path.join(repoRoot, BUNDLE_DIR), targetMainDir, { recursive: true });
}

/** node_modules of the packaged app, pruned to the packages that run. */
async function pruneRuntimeNodeModules(buildPath) {
  const nodeModules = path.join(buildPath, "node_modules");
  if (!existsSync(nodeModules)) return;
  for (const entry of readdirSync(nodeModules)) {
    if (RUNTIME_PACKAGES.includes(entry)) continue;
    await rm(path.join(nodeModules, entry), { recursive: true, force: true });
  }
}

function packagedArchive(resourcesDir) {
  const asar = require("@electron/asar");
  const asarPath = path.join(resourcesDir, "app.asar");
  if (!existsSync(asarPath)) throw new Error(`No app.asar in ${resourcesDir}.`);
  const listing = new Set(asar.listPackage(asarPath, {}).map((file) => file.replaceAll("\\", "/")));
  const read = (file) => asar.extractFile(asarPath, file.replace(/^\//, "").split("/").join(path.sep));
  return { asarPath, listing, read, unpackedDir: `${asarPath}.unpacked` };
}

function resolveInArchive(listing, file) {
  for (const candidate of [file, `${file}.js`, `${file}.json`, `${file}.node`, `${file}/index.js`]) {
    if (listing.has(candidate)) return candidate;
  }
  return undefined;
}

function packageNameOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Every require of a package's code reachable from its main file, resolved
 *  inside the archive; its native files are checked separately. */
function packageRequireProblems(archive, requiredBy, packageName, subpath, seen) {
  const root = `/node_modules/${packageName}`;
  if (!archive.listing.has(`${root}/package.json`)) return [`${requiredBy} requires ${packageName}, which is not in the package`];
  let start;
  if (subpath) {
    start = resolveInArchive(archive.listing, `${root}/${subpath}`);
  } else {
    const manifest = JSON.parse(archive.read(`${root}/package.json`).toString("utf8"));
    start = resolveInArchive(archive.listing, path.posix.join(root, manifest.main ?? "index.js"));
  }
  if (!start) return [`${packageName}${subpath ? `/${subpath}` : ""} has no file to load in the package`];
  const problems = [];
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith(".js") && !file.endsWith(".cjs")) continue;
    const source = archive.read(file).toString("utf8");
    for (const match of source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      const specifier = match[1];
      if (isBuiltin(specifier) || specifier === "electron") continue;
      if (specifier.startsWith(".")) {
        const resolved = resolveInArchive(archive.listing, path.posix.resolve(path.posix.dirname(file), specifier));
        if (resolved) queue.push(resolved);
        else problems.push(`${file} requires ${specifier}, which is not in the package`);
        continue;
      }
      const name = packageNameOf(specifier);
      if (OPTIONAL_PACKAGES.includes(name)) continue;
      problems.push(...packageRequireProblems(archive, file, name, specifier.slice(name.length + 1), seen));
    }
  }
  return problems;
}

/** The native files the checkout has for the target, each unpacked beside the asar. */
function nativeFileProblems(archive, repoRoot, packageName, platform, arch) {
  const prebuilds = path.join(repoRoot, "node_modules", packageName, "prebuilds", `${platform}-${arch}`);
  if (!existsSync(prebuilds)) return [];
  return listFiles(prebuilds)
    .map((file) => `node_modules/${packageName}/prebuilds/${platform}-${arch}/${file}`)
    .filter((file) => NATIVE_FILE_PATTERN.test(`/${file}`))
    .filter((file) => !existsSync(path.join(archive.unpackedDir, ...file.split("/"))))
    .map((file) => `${file} is not unpacked beside the asar`);
}

/**
 * What is wrong with a packaged app's main-process code: it must be exactly
 * the bundle the checkout builds now (no tsc output, nothing stale or
 * missing), node_modules must hold only the packages that run, and every
 * require of the bundle and of those packages must resolve inside the
 * package. `nativeFiles: false` skips the native binaries of the target (a
 * package made on another system lacks them; see packaged-app-contents.test.mjs).
 */
async function packagedMainBundleProblems(resourcesDir, options) {
  const { repoRoot, platform = process.platform, arch = process.arch, nativeFiles = true } = options;
  const archive = packagedArchive(resourcesDir);
  const expected = await buildMainBundleContents(repoRoot);
  const problems = [];
  for (const [file, data] of expected.files) {
    const packaged = `/dist/main/${file}`;
    if (!archive.listing.has(packaged)) problems.push(`${packaged} is missing`);
    else if (!archive.read(packaged).equals(data)) problems.push(`${packaged} is not what the sources build now`);
  }
  const directories = new Set();
  for (const file of expected.files.keys()) {
    const parts = file.split("/");
    for (let index = 1; index < parts.length; index += 1) directories.add(`/dist/main/${parts.slice(0, index).join("/")}`);
  }
  const allowed = new Set([...expected.files.keys(), ...PACKAGED_EXTRA_FILES].map((file) => `/dist/main/${file}`));
  const foreign = [...archive.listing].filter((file) => file.startsWith("/dist/main/") && !allowed.has(file) && !directories.has(file));
  if (foreign.length > 0) problems.push(`dist/main holds files that are not the bundle's: ${foreign.slice(0, 10).join(", ")}`);
  const packages = new Set();
  for (const file of archive.listing) {
    const name = /^\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1];
    if (name && (!name.startsWith("@") || name.includes("/"))) packages.add(name);
  }
  const unexpected = [...packages].filter((name) => !RUNTIME_PACKAGES.includes(name));
  if (unexpected.length > 0) problems.push(`node_modules holds packages the app does not load: ${unexpected.slice(0, 10).join(", ")}`);
  const seen = new Set();
  for (const [output, imports] of expected.externals) {
    const from = `/dist/main/${output}`;
    for (const specifier of imports) {
      if (isBuiltin(specifier) || specifier === "electron" || OPTIONAL_REQUIRES.includes(specifier)) continue;
      if (specifier.startsWith(".")) {
        if (!resolveInArchive(archive.listing, path.posix.resolve(path.posix.dirname(from), specifier))) {
          problems.push(`${from} requires ${specifier}, which is not in the package`);
        }
        continue;
      }
      const name = packageNameOf(specifier);
      if (OPTIONAL_PACKAGES.includes(name)) continue;
      problems.push(...packageRequireProblems(archive, from, name, specifier.slice(name.length + 1), seen));
    }
  }
  if (nativeFiles) {
    for (const name of RUNTIME_PACKAGES) problems.push(...nativeFileProblems(archive, repoRoot, name, platform, arch));
  }
  return [...new Set(problems)];
}

async function verifyPackagedMainBundle(resourcesDir, options) {
  const problems = await packagedMainBundleProblems(resourcesDir, options);
  if (problems.length > 0) {
    throw new Error(`The packaged main process is not the checkout's bundle or cannot load:\n- ${problems.join("\n- ")}`);
  }
}

module.exports = {
  BUNDLE_DIR,
  MAIN_BUNDLE_ENTRIES,
  RUNTIME_PACKAGES,
  SOURCEMAP_DIR,
  buildMainBundleContents,
  installMainBundle,
  packagedMainBundleProblems,
  pruneRuntimeNodeModules,
  verifyMainBundle,
  verifyPackagedMainBundle,
  writeMainBundle
};
