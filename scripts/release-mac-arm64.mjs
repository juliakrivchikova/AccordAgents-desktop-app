#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { verifyReleaseBuildInfo } from "./packaging-boundary.mjs";
import { createReleaseAtFreshCommit, hideOutrankingBetas, preflightReleaseRepo, verifyReleaseListing } from "./release-repo-target.mjs";

const rootDir = process.cwd();
const signedDir = path.join(rootDir, "signed");
const stableTargets = new Set(["patch", "minor", "major"]);
const validTargets = new Set([...stableTargets, "beta"]);
const packageJsonPath = path.join(rootDir, "package.json");

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

function printHelp() {
  console.log(`Usage: npm run release:<patch|minor|major|beta> [-- options]

Creates a macOS arm64 release:
  1. bumps package.json/package-lock.json and commits the bump locally,
  2. tags it locally at v<version>,
  3. builds signed/notarized DMG and signed ZIP artifacts and launch-checks the app,
  4. pushes the bump and the tag to the source repo (a failed build pushes nothing and uses no version),
  5. creates or updates a GitHub Release in the public release repo; a new release is tagged at a new
     empty commit on the release repo's default branch so the update feed lists it first,
  6. checks update.electronjs.org for the ZIP asset.

Options:
  --repo owner/repo              Public GitHub release repo. Defaults to RELEASE_REPO, package.json config.releaseRepo for stable,
                                 or package.json config.betaReleaseRepo for beta.
  --draft                        Create a draft GitHub Release. Auto-update check is skipped.
  --prerelease                   Mark the GitHub Release as a prerelease. Auto-update check is skipped.
  --skip-update-check            Do not query update.electronjs.org after upload.
  --allow-private-release-repo   Allow publishing to a private release repo. Auto-updates will not work there.
  --expect-head <sha>            Stop before bumping unless the source branch, after pulling, is at <sha>.
  --dry-run                      Print the planned release without changing files or GitHub state.
  -h, --help                     Show this help.

Examples:
  gh auth switch --user <your-github-username>
  npm run release:patch
  npm run release:beta
  npm run release:minor
`);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: rootDir,
    env: process.env,
    encoding: options.encoding || "utf8",
    stdio: options.stdio || "pipe"
  });
}

function runInherited(command, args, env = process.env) {
  execFileSync(command, args, {
    cwd: rootDir,
    env,
    stdio: "inherit"
  });
}

// The build runs every dependency's code; it needs no GitHub credentials.
function envWithoutGitHubTokens() {
  const { GH_TOKEN, GITHUB_TOKEN, SOURCE_PUSH_TOKEN, ...env } = process.env;
  return env;
}

// In CI the source repo is checked out without stored credentials; the token
// for pushing the bump and the tag is handed to those two git calls only.
function sourcePushEnv() {
  const token = process.env.SOURCE_PUSH_TOKEN;
  if (!token) {
    return process.env;
  }
  const auth = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`
  };
}

function commandSucceeds(command, args) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env: process.env,
    encoding: "utf8",
    stdio: "ignore"
  });
  return !result.error && result.status === 0;
}

function packageJson() {
  return JSON.parse(readFileSync(packageJsonPath, "utf8"));
}

function configuredReleaseRepo() {
  const config = packageJson().config;
  if (config && typeof config.releaseRepo === "string") {
    return config.releaseRepo;
  }
  return "";
}

function configuredBetaReleaseRepo() {
  const config = packageJson().config;
  if (config && typeof config.betaReleaseRepo === "string") {
    return config.betaReleaseRepo;
  }
  return "";
}

function releaseChannelForTarget(target) {
  return target === "beta" ? "beta" : "stable";
}

function defaultReleaseRepoForTarget(target) {
  return target === "beta" ? configuredBetaReleaseRepo() : configuredReleaseRepo();
}

function parseGitHubRepo(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }

  const shorthandMatch = text.match(/^([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
  if (shorthandMatch) {
    return `${shorthandMatch[1]}/${shorthandMatch[2]}`;
  }

  const githubMatch = text.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:[#?].*)?$/);
  if (githubMatch) {
    return `${githubMatch[1]}/${githubMatch[2]}`;
  }

  return "";
}

function parseRequiredGitHubRepo(value, source) {
  const repo = parseGitHubRepo(value);
  if (!repo) {
    fail(`Invalid GitHub repo for ${source}: ${value}`);
  }
  return repo;
}

function readOptionValue(args, index, optionName) {
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    fail(`Missing value for ${optionName}.`);
  }
  return value;
}

function parseArgs() {
  const envReleaseRepoValue = process.env.RELEASE_REPO?.trim() || "";
  const envReleaseRepo = envReleaseRepoValue ? parseRequiredGitHubRepo(envReleaseRepoValue, "RELEASE_REPO") : "";
  const options = {
    target: "current",
    releaseRepo: envReleaseRepo,
    draft: false,
    prerelease: false,
    skipUpdateCheck: false,
    allowPrivateReleaseRepo: false,
    expectHead: "",
    dryRun: false
  };

  let positionalTarget = "";
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    }
    if (arg === "--repo") {
      options.releaseRepo = parseRequiredGitHubRepo(readOptionValue(args, index, arg), arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("--repo=")) {
      options.releaseRepo = parseRequiredGitHubRepo(arg.slice("--repo=".length), "--repo");
      continue;
    }
    if (arg === "--draft") {
      options.draft = true;
      continue;
    }
    if (arg === "--prerelease") {
      options.prerelease = true;
      continue;
    }
    if (arg === "--skip-update-check") {
      options.skipUpdateCheck = true;
      continue;
    }
    if (arg === "--allow-private-release-repo") {
      options.allowPrivateReleaseRepo = true;
      continue;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--expect-head") {
      options.expectHead = readOptionValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      fail(`Unknown option: ${arg}`);
    }
    if (positionalTarget) {
      fail(`Unexpected extra release target: ${arg}`);
    }
    positionalTarget = arg;
  }

  if (positionalTarget) {
    options.target = positionalTarget;
  }
  if (!validTargets.has(options.target)) {
    fail(`Invalid release target: ${options.target}. Use patch, minor, major, or beta.`);
  }
  if (options.target === "beta" && (options.draft || options.prerelease)) {
    fail("Beta releases must be ordinary published GitHub Releases in the beta repo. Do not pass --draft or --prerelease.");
  }
  if (!options.releaseRepo) {
    options.releaseRepo = parseGitHubRepo(defaultReleaseRepoForTarget(options.target));
  }
  if (!options.releaseRepo) {
    fail(`Could not determine ${releaseChannelForTarget(options.target)} release repo. Set package.json config.${options.target === "beta" ? "betaReleaseRepo" : "releaseRepo"}, RELEASE_REPO, or pass --repo owner/repo.`);
  }
  const stableReleaseRepo = parseGitHubRepo(configuredReleaseRepo());
  if (options.target === "beta" && stableReleaseRepo && options.releaseRepo.toLowerCase() === stableReleaseRepo.toLowerCase()) {
    fail(`Beta releases must not target the stable release repo ${stableReleaseRepo}. Use ${configuredBetaReleaseRepo() || "a beta release repo"} or pass --repo owner/repo for another beta/test repo.`);
  }

  return options;
}

function requireCommand(command, args = ["--version"]) {
  if (!commandSucceeds(command, args)) {
    fail(`Required command is unavailable or failed: ${command}`);
  }
}

function ensureCleanWorktree() {
  const status = run("git", ["status", "--porcelain"]).trim();
  if (status) {
    fail("Release requires a clean worktree.");
  }
}

function ensureSourceBranch(sourceBranch) {
  const currentBranch = run("git", ["branch", "--show-current"]).trim();
  if (currentBranch !== sourceBranch) {
    fail(`Release must run from ${sourceBranch}. Current branch: ${currentBranch || "unknown"}.`);
  }
}

function releaseRepoInfo(releaseRepo) {
  const raw = run("gh", [
    "repo",
    "view",
    releaseRepo,
    "--json",
    "defaultBranchRef,isPrivate,url"
  ]);
  return JSON.parse(raw);
}

function currentVersion() {
  return packageJson().version;
}

function parseSemver(version) {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+)\.(\d+))?$/);
  if (!match) {
    fail(`Unsupported package version for release calculation: ${version}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prereleaseName: match[4] || "",
    prereleaseNumber: match[5] ? Number(match[5]) : undefined
  };
}

function nextStableVersion(version, target) {
  const current = parseSemver(version);
  if (target === "patch" && current.prereleaseName) {
    return `${current.major}.${current.minor}.${current.patch}`;
  }
  if (target === "patch") {
    return `${current.major}.${current.minor}.${current.patch + 1}`;
  }
  if (target === "minor") {
    return `${current.major}.${current.minor + 1}.0`;
  }
  if (target === "major") {
    return `${current.major + 1}.0.0`;
  }
  fail(`Unsupported stable release target: ${target}`);
}

function nextBetaVersion(version) {
  const current = parseSemver(version);
  if (current.prereleaseName === "beta" && typeof current.prereleaseNumber === "number") {
    return `${current.major}.${current.minor}.${current.patch}-beta.${current.prereleaseNumber + 1}`;
  }
  if (current.prereleaseName) {
    fail(`Cannot calculate beta release from unsupported prerelease version: ${version}`);
  }
  return `${current.major}.${current.minor}.${current.patch + 1}-beta.1`;
}

function nextVersionForTarget(target, version) {
  return target === "beta" ? nextBetaVersion(version) : nextStableVersion(version, target);
}

function productName() {
  const currentPackageJson = packageJson();
  return currentPackageJson.productName || currentPackageJson.name;
}

function bumpVersion(target, sourceBranch) {
  const beforeVersion = currentVersion();
  console.log(`\n==> Bumping ${target} version from ${beforeVersion}`);
  const versionTarget = target === "beta" ? nextBetaVersion(beforeVersion) : target;
  runInherited("npm", ["version", versionTarget, "--no-git-tag-version"]);

  const afterVersion = currentVersion();
  runInherited("git", ["add", "package.json", "package-lock.json"]);
  runInherited("git", ["commit", "-m", `Bump version to ${afterVersion}`]);

  return afterVersion;
}

function localTagCommit(tagName) {
  try {
    return run("git", ["rev-list", "-n", "1", `refs/tags/${tagName}`]).trim();
  } catch {
    return "";
  }
}

function remoteTagExists(tagName) {
  return run("git", ["ls-remote", "--tags", "origin", `refs/tags/${tagName}`]).trim().length > 0;
}

// The bump commit and tag stay local until the signed build succeeded, so a
// failed build uses no version.
function ensureSourceTag(tagName) {
  const headCommit = run("git", ["rev-parse", "HEAD"]).trim();
  const localCommit = localTagCommit(tagName);
  const existsOnRemote = remoteTagExists(tagName);

  if (localCommit && localCommit !== headCommit) {
    fail(`Local tag ${tagName} points at ${localCommit}, not current HEAD ${headCommit}.`);
  }

  if (existsOnRemote) {
    if (!localCommit) {
      runInherited("git", ["fetch", "origin", "tag", tagName]);
    }
    const fetchedCommit = localTagCommit(tagName);
    if (fetchedCommit !== headCommit) {
      fail(`Remote tag ${tagName} points at ${fetchedCommit}, not current HEAD ${headCommit}.`);
    }
    console.log(`\n==> Source tag ${tagName} already exists on current HEAD`);
    return;
  }

  if (!localCommit) {
    console.log(`\n==> Creating source tag ${tagName}`);
    runInherited("git", ["tag", "-a", tagName, "-m", `Release ${tagName}`]);
  }
}

function pushSource(sourceBranch, tagName) {
  console.log(`\n==> Pushing the version bump and source tag ${tagName}`);
  try {
    runInherited("git", ["push", "--atomic", "origin", `HEAD:refs/heads/${sourceBranch}`, `refs/tags/${tagName}`], sourcePushEnv());
  } catch {
    rollBackLocalBump(tagName);
    fail(`Pushing ${tagName} to ${sourceBranch} failed, so nothing was published and no version was used. If ${sourceBranch} moved meanwhile, start a new release for the commit you want.`);
  }
}

function rollBackLocalBump(tagName) {
  console.log(`\n==> Dropping the unpushed version bump and tag ${tagName}`);
  try {
    runInherited("git", ["tag", "-d", tagName]);
  } catch {
    // The tag was never created.
  }
  runInherited("git", ["reset", "--hard", "HEAD~1"]);
}

function requireFile(filePath) {
  if (!existsSync(filePath) || !statSync(filePath).isFile() || statSync(filePath).size === 0) {
    fail(`Required release artifact is missing or empty: ${path.relative(rootDir, filePath)}`);
  }
  return filePath;
}

function releaseAssets(version) {
  const name = productName();
  const dmgPath = requireFile(path.join(signedDir, `${name}-${version}-arm64.dmg`));
  const dmgChecksumPath = requireFile(`${dmgPath}.sha256`);
  const zipPath = requireFile(path.join(signedDir, `${name}-${version}-darwin-arm64.zip`));
  const zipChecksumPath = requireFile(`${zipPath}.sha256`);
  return [dmgPath, dmgChecksumPath, zipPath, zipChecksumPath];
}

function releaseNotes(tagName, assets) {
  const checksumLines = assets
    .filter((assetPath) => assetPath.endsWith(".sha256"))
    .map((assetPath) => `- \`${readFileSync(assetPath, "utf8").trim()}\``)
    .join("\n");

  return `${productName()} ${tagName}

Artifacts:
- DMG: signed and notarized macOS Apple Silicon installer for direct download.
- ZIP: signed macOS Apple Silicon app archive for update.electronjs.org.

Checksums:
${checksumLines}
`;
}

function releaseExists(tagName, releaseRepo) {
  return commandSucceeds("gh", ["release", "view", tagName, "--repo", releaseRepo]);
}

function createOrUpdateGitHubRelease(options, tagName, releaseRepoBranch, assets) {
  const title = `${productName()} ${tagName}`;
  const notes = releaseNotes(tagName, assets);

  if (releaseExists(tagName, options.releaseRepo)) {
    console.log(`\n==> Updating existing GitHub Release ${tagName} in ${options.releaseRepo}`);
    runInherited("gh", ["release", "upload", tagName, ...assets, "--repo", options.releaseRepo, "--clobber"]);
    runInherited("gh", ["release", "edit", tagName, "--repo", options.releaseRepo, "--title", title, "--notes", notes]);
    return;
  }

  console.log(`\n==> Creating GitHub Release ${tagName} in ${options.releaseRepo}`);
  const releaseArgs = [...assets, "--repo", options.releaseRepo, "--title", title, "--notes", notes];

  if (options.draft) {
    releaseArgs.push("--draft");
  }
  if (options.prerelease) {
    releaseArgs.push("--prerelease");
  }
  if (!options.draft && !options.prerelease) {
    releaseArgs.push("--latest");
  }

  try {
    return createReleaseAtFreshCommit(
      { releaseRepo: options.releaseRepo, branch: releaseRepoBranch, tagName, releaseArgs },
      { gh: (args) => runInherited("gh", args) }
    );
  } catch (error) {
    fail(`Publishing ${tagName} to ${options.releaseRepo} failed after the version bump and build: ${error.message}
Do not rerun the release. If ${tagName} is missing from ${options.releaseRepo}, create it by hand from ${path.relative(rootDir, signedDir)}/ at a new empty commit on ${releaseRepoBranch} (see scripts/release-repo-target.mjs), never with --target ${releaseRepoBranch}.`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function queryUpdateEndpoint(options, version, fromVersion) {
  const endpoint = `https://update.electronjs.org/${options.releaseRepo}/darwin-arm64/${fromVersion}`;
  const response = await fetch(endpoint, {
    headers: {
      "User-Agent": `${packageJson().name || "accordagents"}-release-check`
    }
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Update check failed with HTTP ${response.status}: ${body.trim() || response.statusText}`);
  }

  const updateInfo = await response.json();
  if (!updateInfo || typeof updateInfo.url !== "string" || typeof updateInfo.name !== "string") {
    throw new Error(`Unexpected update response: ${JSON.stringify(updateInfo)}`);
  }
  if (!updateInfo.url.includes(".zip")) {
    throw new Error(`Update response did not point at a ZIP asset: ${updateInfo.url}`);
  }
  if (!`${updateInfo.name} ${updateInfo.url}`.includes(version)) {
    throw new Error(`Update response did not mention expected version ${version}: ${updateInfo.name} ${updateInfo.url}`);
  }

  return { endpoint, updateInfo };
}

async function checkUpdateEndpoint(options, version, fromVersion, releaseRepoIsPrivate) {
  if (options.skipUpdateCheck || options.draft || options.prerelease) {
    console.log("\n==> Skipping update.electronjs.org check");
    return;
  }
  if (releaseRepoIsPrivate) {
    console.log("\n==> Skipping update.electronjs.org check because the release repo is private");
    return;
  }

  console.log("\n==> Checking update.electronjs.org");
  let lastError = null;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const { endpoint, updateInfo } = await queryUpdateEndpoint(options, version, fromVersion);
      console.log(`Update endpoint: ${endpoint}`);
      console.log(`Release name: ${updateInfo.name}`);
      console.log(`Update ZIP: ${updateInfo.url}`);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 6) {
        console.warn("Update check failed; retrying in 10s.");
        await sleep(10_000);
      }
    }
  }

  throw lastError;
}

const options = parseArgs();
const sourceBranch = options.target === "beta" ? "beta" : "main";

if (options.dryRun) {
  const fromVersion = currentVersion();
  const nextVersion = nextVersionForTarget(options.target, fromVersion);
  console.log(`Release target: ${options.target}`);
  console.log(`Release channel: ${releaseChannelForTarget(options.target)}`);
  console.log(`Source branch: ${sourceBranch}`);
  console.log(`Release repo: ${options.releaseRepo}`);
  console.log(`Current version: ${fromVersion}`);
  console.log(`Next version: ${nextVersion}`);
  console.log("Build: npm run signed:mac-arm64");
  console.log(`GitHub Release state: ${options.draft ? "draft" : options.prerelease ? "prerelease" : "published"}`);
  console.log("Release tag target: new empty commit on the release repo's default branch");
  console.log(`Update check: ${options.skipUpdateCheck || options.draft || options.prerelease ? "skipped" : "enabled against release repo"}`);
  console.log(`Expected source commit: ${options.expectHead || "any"}`);
  process.exit(0);
}

requireCommand("git");
requireCommand("npm");
requireCommand("gh");

console.log(`\n==> Validating release repo ${options.releaseRepo}`);
const repoInfo = releaseRepoInfo(options.releaseRepo);
if (repoInfo.isPrivate && !options.allowPrivateReleaseRepo) {
  fail(`${options.releaseRepo} is private. update.electronjs.org requires a public GitHub release repo. Make it public or rerun with --allow-private-release-repo for a download-only release.`);
}
if (repoInfo.isPrivate) {
  console.warn(`${options.releaseRepo} is private; update.electronjs.org will not see this release.`);
}

console.log(`Release repo URL: ${repoInfo.url}`);

console.log(`\n==> Validating source branch ${sourceBranch}`);
ensureSourceBranch(sourceBranch);
ensureCleanWorktree();
runInherited("git", ["pull", "--ff-only", "origin", sourceBranch]);
ensureCleanWorktree();
if (options.expectHead) {
  const headCommit = run("git", ["rev-parse", "HEAD"]).trim();
  if (headCommit !== options.expectHead) {
    fail(`${sourceBranch} moved to ${headCommit} after this release was started for ${options.expectHead}. Nothing was bumped. Start a new release for the commit you want, after reconciling any earlier attempt that failed after its bump.`);
  }
}

const releaseRepoBranch = repoInfo.defaultBranchRef?.name || "main";
const plannedTagName = `v${nextVersionForTarget(options.target, currentVersion())}`;
console.log(`\n==> Checking that ${options.releaseRepo} can take ${plannedTagName}`);
try {
  preflightReleaseRepo(options.releaseRepo, releaseRepoBranch, plannedTagName);
} catch (error) {
  fail(error.message);
}

const previousVersion = currentVersion();
const version = bumpVersion(options.target, sourceBranch);
const tagName = `v${version}`;
if (tagName !== plannedTagName) {
  try {
    preflightReleaseRepo(options.releaseRepo, releaseRepoBranch, tagName);
  } catch (error) {
    rollBackLocalBump(tagName);
    fail(error.message);
  }
}
ensureSourceTag(tagName);

console.log("\n==> Building signed macOS arm64 artifacts");
try {
  runInherited("npm", ["run", "signed:mac-arm64"], envWithoutGitHubTokens());
} catch {
  rollBackLocalBump(tagName);
  fail(`The signed build failed before anything was pushed, so ${tagName} was not used. Fix the cause and release again.`);
}
try {
  const name = productName();
  verifyReleaseBuildInfo(path.join(rootDir, "out", `${name}-darwin-arm64`, `${name}.app`, "Contents", "Resources", "app.asar"), tagName);
} catch (error) {
  rollBackLocalBump(tagName);
  fail(`${error.message} Nothing was pushed, so ${tagName} was not used.`);
}
pushSource(sourceBranch, tagName);

const assets = releaseAssets(version);
const targetCommit = createOrUpdateGitHubRelease(options, tagName, releaseRepoBranch, assets);
if (options.target === "beta") {
  // The release is out already: a failure here is tried again, and what stays wrong is reported below.
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      hideOutrankingBetas({ releaseRepo: options.releaseRepo, tagName });
      break;
    } catch (error) {
      console.warn(`The earlier betas could not be marked: ${error.message.trim()}`);
      await sleep(5_000);
    }
  }
}
const listingProblem =
  targetCommit && !options.draft
    ? await verifyReleaseListing({ releaseRepo: options.releaseRepo, tagName, targetCommit, checkOrder: !options.prerelease })
    : "";
if (listingProblem) {
  console.warn(`\n${tagName} is published in ${options.releaseRepo}, but ${listingProblem}.`);
}
let updateCheckError = null;
try {
  await checkUpdateEndpoint(options, version, previousVersion, repoInfo.isPrivate);
} catch (error) {
  updateCheckError = error;
}
if (listingProblem) {
  fail(`${tagName} is published, but ${listingProblem}. Do not rerun the release.${updateCheckError ? `\nUpdate check: ${updateCheckError.message}` : ""}`);
}
if (updateCheckError) {
  throw updateCheckError;
}

console.log(`\nRelease ${tagName} is ready in ${options.releaseRepo}.`);
