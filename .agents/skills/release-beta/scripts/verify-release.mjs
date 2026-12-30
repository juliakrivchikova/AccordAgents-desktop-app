#!/usr/bin/env node

import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { packagedGeminiMcpProxyProblem } from "../../../../scripts/verify-packaged-gemini-mcp-proxy.mjs";

const rootDir = process.cwd();
const packageJsonPath = path.join(rootDir, "package.json");

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function pass(message) {
  console.log(`PASS: ${message}`);
}

function readRootPackageJson() {
  if (!existsSync(packageJsonPath)) {
    fail(`Run from the AccordAgents repository root; missing ${packageJsonPath}`);
  }
  return JSON.parse(readFileSync(packageJsonPath, "utf8"));
}

function dependencyPath(nodeModulesPath, dependency) {
  return path.join(nodeModulesPath, ...dependency.split("/"));
}

function isInside(parentPath, childPath) {
  const relative = path.relative(parentPath, childPath);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

// Each release platform is built on its own native machine and architecture.
const releasePlatforms = {
  darwin: { arch: "arm64", rollupPackage: "rollup-darwin-arm64" },
  win32: { arch: "x64", rollupPackage: "rollup-win32-x64-msvc" }
};

function versionParts(version) {
  return version.replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
}

function isOlderVersion(version, minimum) {
  const actual = versionParts(version);
  const required = versionParts(minimum);
  for (let index = 0; index < required.length; index += 1) {
    if ((actual[index] ?? 0) !== required[index]) return (actual[index] ?? 0) < required[index];
  }
  return false;
}

// Electron installs itself with @electron/get, an ES module it loads with
// require, so npm ci on an older Node fails halfway with ERR_REQUIRE_ESM.
// package.json engines.node names the minimum.
function verifyNodeVersion() {
  const range = readRootPackageJson().engines?.node ?? "";
  const minimum = /^>=\s*(\d+\.\d+\.\d+)$/.exec(range.trim())?.[1];
  if (!minimum) {
    fail(`package.json engines.node must be ">=X.Y.Z"; it is ${JSON.stringify(range)}`);
  }
  if (isOlderVersion(process.versions.node, minimum)) {
    fail(`Node ${process.version} is older than the ${minimum} that package.json engines.node requires; install Node ${minimum} or later`);
  }
  return minimum;
}

function verifyEnvironment() {
  const expected = releasePlatforms[process.platform];
  if (!expected) {
    fail(`Releases are built on macOS or Windows; current platform is ${process.platform}`);
  }
  if (process.arch !== expected.arch) {
    fail(`${process.platform} releases require native ${expected.arch} Node; current architecture is ${process.arch}`);
  }
  const minimumNode = verifyNodeVersion();
  pass(`native ${process.platform} ${process.arch} Node ${process.version} (at least ${minimumNode})`);
}

function verifyPreflight() {
  const packageJson = readRootPackageJson();
  verifyEnvironment();

  const nodeModulesPath = path.join(rootDir, "node_modules");
  if (!existsSync(nodeModulesPath)) {
    fail("node_modules is missing; run npm ci in this checkout");
  }
  const nodeModulesStat = lstatSync(nodeModulesPath);
  if (nodeModulesStat.isSymbolicLink()) {
    fail("node_modules is a symlink; run npm ci in this checkout instead");
  }
  if (!nodeModulesStat.isDirectory()) {
    fail("node_modules is not a directory");
  }

  const realNodeModulesPath = realpathSync(nodeModulesPath);
  const expectedNodeModulesPath = path.resolve(nodeModulesPath);
  if (realNodeModulesPath !== expectedNodeModulesPath) {
    fail(`node_modules resolves outside this checkout: ${realNodeModulesPath}`);
  }
  if (!existsSync(path.join(nodeModulesPath, ".package-lock.json"))) {
    fail("node_modules lacks npm's installation lock; run npm ci in this checkout");
  }

  const productionDependencies = Object.keys(packageJson.dependencies || {});
  const developmentDependencies = Object.keys(packageJson.devDependencies || {});
  const installedDependencies = [
    ...productionDependencies,
    ...developmentDependencies
  ];
  for (const dependency of installedDependencies) {
    const installedPath = dependencyPath(nodeModulesPath, dependency);
    if (!existsSync(path.join(installedPath, "package.json"))) {
      fail(`package dependency is not installed locally: ${dependency}`);
    }
    const realInstalledPath = realpathSync(installedPath);
    if (!isInside(realNodeModulesPath, realInstalledPath)) {
      fail(`package dependency resolves outside this checkout: ${dependency} -> ${realInstalledPath}`);
    }
  }

  const requiredBins = ["electron-forge", "tsc", "vite"];
  for (const requiredBin of requiredBins) {
    if (!existsSync(path.join(nodeModulesPath, ".bin", requiredBin))) {
      fail(`npm development binary is missing: node_modules/.bin/${requiredBin}`);
    }
  }

  const rollupNativePackage = releasePlatforms[process.platform].rollupPackage;
  if (!existsSync(path.join(nodeModulesPath, "@rollup", rollupNativePackage, "package.json"))) {
    fail(`${rollupNativePackage} is missing; rerun npm ci under native ${process.arch} Node`);
  }

  pass(
    `real local node_modules with ${productionDependencies.length} production and ${developmentDependencies.length} development dependencies`
  );
}

async function verifyPackagedApp(appArgument) {
  if (!appArgument) {
    fail("Usage: verify-release.mjs packaged <path/to/AccordAgents.app | packaged Windows folder>");
  }

  const packageJson = readRootPackageJson();
  const appPath = path.resolve(rootDir, appArgument);
  const asarPath = process.platform === "win32"
    ? path.join(appPath, "resources", "app.asar")
    : path.join(appPath, "Contents", "Resources", "app.asar");
  if (!existsSync(asarPath)) {
    fail(`Packaged app.asar not found: ${asarPath}`);
  }

  const { headHasReleaseTag, readBuildInfo, verifyReleaseBuildInfo, verifyRuntimeArchive } = await import(pathToFileURL(path.join(rootDir, "scripts", "packaging-boundary.mjs")).href);
  let packagedFiles;
  try {
    packagedFiles = new Set(verifyRuntimeArchive(asarPath));
  } catch (error) {
    fail(error.message);
  }
  pass("app.asar holds only runtime files");

  const { extractFile } = await import("@electron/asar");
  const requiredFiles = ["/package.json"];
  for (const requiredFile of requiredFiles) {
    if (!packagedFiles.has(requiredFile)) {
      fail(`Packaged app is missing ${requiredFile}`);
    }
  }

  const packagedPackageJson = JSON.parse(extractFile(asarPath, "package.json").toString("utf8"));
  if (packagedPackageJson.version !== packageJson.version) {
    fail(`Packaged version ${packagedPackageJson.version} does not match checkout version ${packageJson.version}`);
  }

  pass(`packaged version matches ${packageJson.version}`);

  // Only the main-process bundle this checkout builds is accepted: no tsc
  // output, nothing stale or missing, and every require it and node-pty make
  // resolves inside the package. Then each file the app starts is run.
  const { default: mainBundle } = await import(pathToFileURL(path.join(rootDir, "scripts", "main-bundle.cjs")).href);
  const { runPackagedEntries } = await import(pathToFileURL(path.join(rootDir, "scripts", "verify-packaged-entries.mjs")).href);
  try {
    await mainBundle.verifyPackagedMainBundle(path.dirname(asarPath), { repoRoot: rootDir });
  } catch (error) {
    fail(error.message);
  }
  pass("app.asar runs this checkout's main-process bundle, and every runtime require resolves inside the package");
  try {
    await runPackagedEntries(appPath);
  } catch (error) {
    fail(error.message);
  }
  pass("the packaged terminal host, file filter, preload and agy MCP bridge run");

  // A build of the release tag must say so, or every installation of it
  // reports as a team device. The release names its tag
  // (ACCORDAGENTS_RELEASE_TAG); otherwise the checkout's tags tell. Trial
  // builds (no tag) are team builds.
  const releaseTag = process.env.ACCORDAGENTS_RELEASE_TAG?.trim();
  let tagBuild;
  try {
    tagBuild = Boolean(releaseTag) || headHasReleaseTag(rootDir, packageJson.version);
  } catch (error) {
    fail(`Could not tell whether this checkout is a release tag: ${error.message}`);
  }
  if (releaseTag && releaseTag !== `v${packageJson.version}`) {
    fail(`Release tag ${releaseTag} does not match checkout version ${packageJson.version}`);
  }
  if (tagBuild) {
    try {
      verifyReleaseBuildInfo(asarPath, `v${packageJson.version}`);
    } catch (error) {
      fail(error.message);
    }
    pass("packaged app is stamped as built from its release tag");
  } else {
    pass(`not a release tag build (stamp: ${JSON.stringify(readBuildInfo(asarPath) ?? null)}): the packaged app reports as a team device`);
  }

  // Speech to text runs these programs from the app's resources; a Mac app
  // built without one would offer its model and fail when it is picked.
  if (process.platform === "darwin") {
    for (const program of [["whisper", "whisper-server"], ["tinyasr", "accordagents-tinyasr"]]) {
      const engine = path.join(appPath, "Contents", "Resources", ...program);
      if (!existsSync(engine)) {
        fail(`Packaged app is missing the speech-to-text engine: ${engine}`);
      }
    }
    pass("speech-to-text engines are packaged");
  }

  verifyGeminiMcpProxy(appPath);
}

function verifyGeminiMcpProxy(appPath) {
  const problem = packagedGeminiMcpProxyProblem(appPath);
  if (problem) {
    fail(problem);
  }
  pass("native Antigravity MCP proxy is packaged and answers its self-check");
}

const [command, argument] = process.argv.slice(2);
if (command === "environment") {
  verifyEnvironment();
} else if (command === "preflight") {
  verifyPreflight();
} else if (command === "packaged") {
  await verifyPackagedApp(argument);
} else {
  fail("Usage: verify-release.mjs <environment|preflight|packaged> [AccordAgents.app path | packaged Windows folder]");
}
