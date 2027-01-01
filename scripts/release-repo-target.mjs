import { execFileSync } from "node:child_process";

function ghApi(args) {
  return JSON.parse(
    execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  );
}

function ghInherited(args) {
  execFileSync("gh", args, { stdio: "inherit" });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// update.electronjs.org serves the first published release in GitHub's release list that is neither a
// draft nor a pre-release. Some minutes after a publish GitHub orders that list by the UTC day of each
// tag's commit, newest first, and within a day by tag compared as text, so v1.11.31-beta.9 stood above
// v1.11.31-beta.10 of the same day and the feed never offered beta.10 (2027-01-01; the rule matched all
// 99 releases listed then). Hence each release is tagged at a fresh empty commit, which gives it its own
// day, and the betas of that day that would stand above a new one are marked as pre-releases.

function releaseTagCommit(releaseRepo, tagName, api) {
  const refs = api([`repos/${releaseRepo}/git/matching-refs/tags/${tagName}`]);
  const ref = refs.find((candidate) => candidate.ref === `refs/tags/${tagName}`);
  return ref ? ref.object.sha : "";
}

// GitHub ignores the release target when the tag already exists, so such a release would keep the
// old commit date and stay hidden from the feed.
export function preflightReleaseRepo(releaseRepo, branch, tagName, { api = ghApi } = {}) {
  if (!api([`repos/${releaseRepo}`]).permissions?.push) {
    throw new Error(`The current GitHub account cannot push to ${releaseRepo}.`);
  }
  api([`repos/${releaseRepo}/git/ref/heads/${branch}`]);
  const existing = releaseTagCommit(releaseRepo, tagName, api);
  if (existing) {
    throw new Error(
      `Tag ${tagName} already exists in ${releaseRepo} at ${existing}; a release on it would stay hidden from the update feed. Release another version, or remove that tag from ${releaseRepo} if no release uses it.`
    );
  }
}

export function createReleaseTargetCommit(releaseRepo, branch, tagName, { api = ghApi, warn = console.warn } = {}) {
  const headSha = api([`repos/${releaseRepo}/git/ref/heads/${branch}`]).object.sha;
  const treeSha = api([`repos/${releaseRepo}/git/commits/${headSha}`]).tree.sha;
  const commit = api([
    "--method",
    "POST",
    `repos/${releaseRepo}/git/commits`,
    "-f",
    `message=Release ${tagName}`,
    "-f",
    `tree=${treeSha}`,
    "-f",
    `parents[]=${headSha}`
  ]);
  if (commit.parents?.[0]?.sha !== headSha) {
    throw new Error(`New commit ${commit.sha} in ${releaseRepo} does not descend from ${branch} at ${headSha}.`);
  }

  try {
    // Fast-forward only: a branch that moved meanwhile is left alone; the release tag is created at the commit anyway.
    api(["--method", "PATCH", `repos/${releaseRepo}/git/refs/heads/${branch}`, "-f", `sha=${commit.sha}`]);
  } catch (error) {
    warn(`Could not move ${branch} in ${releaseRepo} to ${commit.sha}; ${tagName} will be created at it anyway. ${error.message}`);
  }

  return commit.sha;
}

// releaseArgs are the `gh release create` arguments after the tag name, without --target.
export function createReleaseAtFreshCommit(
  { releaseRepo, branch, tagName, releaseArgs },
  { api = ghApi, gh = ghInherited, log = console.log, warn = console.warn } = {}
) {
  preflightReleaseRepo(releaseRepo, branch, tagName, { api });
  const targetCommit = createReleaseTargetCommit(releaseRepo, branch, tagName, { api, warn });
  log(`Release tag target: ${targetCommit}`);
  gh(["release", "create", tagName, ...releaseArgs, "--target", targetCommit]);
  return targetCommit;
}

const semverTag = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const isOffered = (release) => !release.draft && !release.prerelease && semverTag.test(release.tag_name);

// --jq keeps the body small however many assets releases carry.
function listReleases(releaseRepo, api) {
  return api([`repos/${releaseRepo}/releases?per_page=100`, "--jq", "[.[] | {tag_name, draft, prerelease, created_at}]"]);
}

// Whether the list settles with `left` above `right`. Right after a publish the list still has the
// newest release first, so its own order then proves nothing.
function outranks(left, right) {
  const [leftDay, rightDay] = [left, right].map((release) => release.created_at.slice(0, 10));
  return leftDay === rightDay ? left.tag_name > right.tag_name : leftDay > rightDay;
}

const betaTag = /^v(\d+\.\d+\.\d+)-beta\.(\d+)$/;

// Marks the earlier betas of the same version that would hide this one from the feed. They keep their
// files and addresses; `gh release edit <tag> --prerelease=false` takes the mark off.
export function hideOutrankingBetas({ releaseRepo, tagName }, { api = ghApi, gh = ghInherited, log = console.log } = {}) {
  const [, core, number] = betaTag.exec(tagName) ?? [];
  if (!core) return;
  const published = api([`repos/${releaseRepo}/releases/tags/${tagName}`, "--jq", "{tag_name, created_at}"]);
  for (const release of listReleases(releaseRepo, api)) {
    const [, otherCore, otherNumber] = betaTag.exec(release.tag_name) ?? [];
    if (otherCore !== core || Number(otherNumber) >= Number(number) || !isOffered(release) || !outranks(release, published)) continue;
    log(`Marking ${release.tag_name} as a pre-release: it would hide ${tagName} from the update feed`);
    gh(["release", "edit", release.tag_name, "--repo", releaseRepo, "--prerelease"]);
  }
}

function releaseListingProblem(releaseRepo, tagName, targetCommit, checkOrder, api) {
  const taggedCommit = releaseTagCommit(releaseRepo, tagName, api);
  if (taggedCommit !== targetCommit) {
    return `tag ${tagName} points at ${taggedCommit || "nothing"}, not ${targetCommit}`;
  }
  if (!checkOrder) {
    return "";
  }
  const [first] = listReleases(releaseRepo, api).filter(isOffered).sort((left, right) => (outranks(left, right) ? -1 : 1));
  return first?.tag_name === tagName ? "" : `${releaseRepo} lists ${first?.tag_name || "no release"} first, so the update feed would not offer ${tagName}`;
}

// Returns "" when the published release sits on its fresh commit and, if checkOrder, heads the release
// list; otherwise a description of what is still wrong after a few attempts. It never throws, because
// the release is already published by the time this runs.
export async function verifyReleaseListing(
  { releaseRepo, tagName, targetCommit, checkOrder },
  { api = ghApi, wait = sleep, attempts = 4, delayMs = 5_000 } = {}
) {
  let problem = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      problem = releaseListingProblem(releaseRepo, tagName, targetCommit, checkOrder, api);
    } catch (error) {
      problem = `the release could not be checked: ${error.message.trim()}`;
    }
    if (!problem) {
      return "";
    }
    if (attempt < attempts) {
      await wait(delayMs);
    }
  }
  return problem;
}
