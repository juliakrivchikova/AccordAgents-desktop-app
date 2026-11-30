import assert from "node:assert/strict";
import test from "node:test";
import {
  CHANNEL_CHECK_RETRIES, compareVersions, createLatestUpdateKeeper, isPrerelease, queryNewerRelease, releaseVersion,
  type FeedFetch, type NewerRelease
} from "./appUpdateLatest";
import { BELOW_EVERY_RELEASE, BETA_UPDATE_REPO, STABLE_UPDATE_REPO, updateFeedFor } from "./appUpdater";
import { createTestNativeUpdater } from "./appUpdateTestFeed";

const wait = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("versions compare as releases do: a beta comes before its release, beta.10 after beta.3", () => {
  assert.equal(compareVersions("1.11.15-beta.3", "1.11.15-beta.10"), -1);
  assert.equal(compareVersions("1.11.15-beta.10", "1.11.15"), -1);
  assert.equal(compareVersions("1.11.14", "1.11.15-beta.3"), -1);
  assert.equal(compareVersions("v1.11.15", "1.11.15"), 0);
  assert.equal(compareVersions("1.12.0", "1.11.99"), 1);
  assert.equal(compareVersions("soon", "1.0.0"), undefined);
  assert.equal(isPrerelease("1.11.15-beta.3"), true);
  assert.equal(isPrerelease("1.11.14"), false);
});

test("a release's version comes from its download address, else its name (Windows names the bare version)", () => {
  assert.equal(releaseVersion({
    releaseName: "AccordAgents v1.11.15-beta.3",
    updateURL: "https://github.com/o/r/releases/download/v1.11.15-beta.3/AccordAgents-1.11.15-beta.3-darwin-arm64.zip"
  }), "1.11.15-beta.3");
  assert.equal(releaseVersion({ releaseName: "AccordAgents v1.11.14" }), "1.11.14");
  assert.equal(releaseVersion({ releaseName: "1.11.14", updateURL: "https://update.electronjs.org/o/r/win32-x64/1.11.13" }), "1.11.14");
  assert.equal(releaseVersion({ releaseName: "Update" }), undefined);
});

function feedAnswer(status: number, body?: unknown): FeedFetch {
  return async () => ({ status, json: async () => body });
}

test("the feed asked with the downloaded version says whether anything is newer, and a failure never reads as an answer", async () => {
  const ask = (fetch: FeedFetch, timeoutMs?: number) => queryNewerRelease({ url: "u", version: "1.11.15-beta.2", headers: {}, fetch, timeoutMs });
  assert.equal(await ask(feedAnswer(204)), undefined);
  assert.deepEqual(await ask(feedAnswer(200, {
    name: "AccordAgents v1.11.15-beta.3",
    url: "https://github.com/o/r/releases/download/v1.11.15-beta.3/a.zip"
  })), { version: "1.11.15-beta.3", name: "AccordAgents v1.11.15-beta.3" });
  // The same release again would be "found" by a native check and clear the
  // ready update: never offered as newer.
  assert.equal(await ask(feedAnswer(200, { name: "x", url: "https://github.com/o/r/releases/download/v1.11.15-beta.2/a.zip" })), undefined);
  await assert.rejects(ask(feedAnswer(500)));
  await assert.rejects(ask(feedAnswer(200, { name: "x" })), /no download/);
  await assert.rejects(ask((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }), 20));
});

test("turning Beta updates off on a beta asks the stable feed from below every release; nothing else moves anyone back", () => {
  assert.deepEqual(updateFeedFor({ betaUpdates: true, returnToStable: false, runningVersion: "1.11.14", platform: "darwin" }),
    { repo: BETA_UPDATE_REPO, feedVersion: "1.11.14", downgradeAllowed: false });
  assert.deepEqual(updateFeedFor({ betaUpdates: false, returnToStable: true, runningVersion: "1.11.15-beta.3", platform: "darwin" }),
    { repo: STABLE_UPDATE_REPO, feedVersion: BELOW_EVERY_RELEASE, downgradeAllowed: true });
  // A beta installed by hand with the switch never touched (or settings that
  // could not be read) stays where it is.
  assert.deepEqual(updateFeedFor({ betaUpdates: false, returnToStable: false, runningVersion: "1.11.15-beta.3", platform: "darwin" }),
    { repo: STABLE_UPDATE_REPO, feedVersion: "1.11.15-beta.3", downgradeAllowed: false });
  assert.deepEqual(updateFeedFor({ betaUpdates: false, returnToStable: true, runningVersion: "1.11.14", platform: "darwin" }),
    { repo: STABLE_UPDATE_REPO, feedVersion: "1.11.14", downgradeAllowed: false });
  assert.deepEqual(updateFeedFor({ betaUpdates: true, returnToStable: false, runningVersion: "1.11.14", platform: "win32" }),
    { repo: STABLE_UPDATE_REPO, feedVersion: "1.11.14", downgradeAllowed: false });
});

function makeKeeper(newerThan: (version: string) => Promise<NewerRelease | undefined>, overrides: { downloadTimeoutMs?: number; intervalMs?: number } = {}) {
  const log: string[] = [];
  let checks = 0;
  const keeper = createLatestUpdateKeeper({
    check: () => { checks += 1; },
    newerThan,
    intervalMs: 15,
    log: (event) => { log.push(event); },
    ...overrides
  });
  return { keeper, log, checks: () => checks };
}

const beta2 = { releaseName: "AccordAgents v1.11.15-beta.2", updateURL: "https://github.com/o/r/releases/download/v1.11.15-beta.2/a.zip" };
const beta3 = { releaseName: "AccordAgents v1.11.15-beta.3", updateURL: "https://github.com/o/r/releases/download/v1.11.15-beta.3/a.zip" };

test("after a download the native updater is asked only when the feed has something newer than it", async () => {
  // The User's desktop, 2026-10-29: an hourly native check after the download
  // found nothing new and cleared the ready update; Restart then failed.
  let newest: NewerRelease | undefined;
  const asked: string[] = [];
  const harness = makeKeeper(async (version) => { asked.push(version); return newest; });
  try {
    assert.equal(harness.checks(), 1, "asked at once");
    await wait(40);
    assert.equal(harness.checks(), 1, "not again while that check runs");
    harness.keeper.notAvailable();
    await wait(40);
    assert.ok(harness.checks() >= 2, "and every interval while nothing is downloaded");
    harness.keeper.downloaded(beta2);
    const atDownload = harness.checks();
    await wait(60);
    assert.equal(harness.checks(), atDownload, "no native check while nothing is newer than the download");
    assert.ok(asked.length >= 2 && asked.every((version) => version === "1.11.15-beta.2"), "the feed is asked with the downloaded version");
    newest = { version: "1.11.15-beta.3" };
    await wait(30);
    assert.equal(harness.checks(), atDownload + 1, "the newer release is downloaded, once");
    await wait(40);
    assert.equal(harness.checks(), atDownload + 1, "not asked again while that download runs");
    harness.keeper.downloaded(beta3);
    assert.equal(harness.keeper.status().downloadedVersion, "1.11.15-beta.3");
  } finally {
    harness.keeper.dispose();
  }
});

test("a download whose version cannot be read is never checked over again", async () => {
  const harness = makeKeeper(async () => ({ version: "9.9.9" }));
  try {
    harness.keeper.downloaded({ releaseName: "Update" });
    const atDownload = harness.checks();
    await wait(50);
    assert.equal(harness.checks(), atDownload);
    assert.ok(harness.log.includes("app-update-version-unknown"));
    await harness.keeper.ensureLatest();
    assert.equal(harness.checks(), atDownload);
  } finally {
    harness.keeper.dispose();
  }
});

test("a feed that cannot answer leaves the download alone", async () => {
  const harness = makeKeeper(async () => { throw new Error("offline"); });
  try {
    harness.keeper.downloaded(beta2);
    const atDownload = harness.checks();
    await wait(50);
    assert.equal(harness.checks(), atDownload);
    assert.ok(harness.log.includes("app-update-latest-check-failed"));
    await harness.keeper.ensureLatest();
    assert.equal(harness.checks(), atDownload, "a restart installs what is downloaded");
  } finally {
    harness.keeper.dispose();
  }
});

test("before a restart a newer release is downloaded first, and the restart waits for it", async () => {
  let newest: NewerRelease | undefined;
  const harness = makeKeeper(async () => newest);
  try {
    harness.keeper.downloaded(beta2);
    newest = { version: "1.11.15-beta.3" };
    const before = harness.checks();
    let done = false;
    const ensuring = harness.keeper.ensureLatest().then(() => { done = true; });
    await wait(10);
    assert.equal(harness.keeper.status().preparing, true, "the button shows it is preparing");
    assert.ok(harness.checks() > before, "the newer release is asked for");
    assert.equal(done, false, "the restart waits for the download");
    newest = undefined;
    harness.keeper.downloaded(beta3);
    await ensuring;
    assert.equal(harness.keeper.status().preparing, false);
    assert.equal(harness.keeper.status().downloadedVersion, "1.11.15-beta.3");
    assert.ok(harness.log.includes("app-update-latest-ready"));
  } finally {
    harness.keeper.dispose();
  }
});

test("a newer download that fails or never ends does not hold the restart", async () => {
  const failing = makeKeeper(async () => ({ version: "1.11.15-beta.3" }));
  try {
    failing.keeper.downloaded(beta2);
    const ensuring = failing.keeper.ensureLatest();
    await wait(5);
    failing.keeper.failed("network");
    await ensuring;
    assert.equal(failing.keeper.status().downloadedVersion, "1.11.15-beta.2", "what is downloaded installs");
  } finally {
    failing.keeper.dispose();
  }
  const stuck = makeKeeper(async () => ({ version: "1.11.15-beta.3" }), { downloadTimeoutMs: 30 });
  try {
    stuck.keeper.downloaded(beta2);
    await stuck.keeper.ensureLatest();
    assert.ok(stuck.log.includes("app-update-latest-timeout"));
  } finally {
    stuck.keeper.dispose();
  }
});

test("a slow download is not taken for a lost check: no second check is started under it", async () => {
  const log: string[] = [];
  let checks = 0;
  const keeper = createLatestUpdateKeeper({
    check: () => { checks += 1; },
    newerThan: async () => undefined,
    intervalMs: 10,
    checkStaleMs: 20,
    downloadStaleMs: 10_000,
    log: (event) => { log.push(event); }
  });
  try {
    keeper.available();
    await wait(80);
    assert.equal(checks, 1, "the download is still running: no overlapping check");
    assert.ok(!log.includes("app-update-check-stale"));
  } finally {
    keeper.dispose();
  }
});

test("a check whose events were lost ends a wait by its stage's limit", async () => {
  const keeper = createLatestUpdateKeeper({
    check: () => undefined,
    newerThan: async () => undefined,
    intervalMs: 60_000,
    checkStaleMs: 30,
    downloadStaleMs: 60_000,
    stalePollMs: 10,
    log: () => undefined
  });
  try {
    const started = Date.now();
    let switched = false;
    await keeper.startOver(() => { switched = true; return true; });
    assert.ok(switched);
    assert.ok(Date.now() - started < 1_000, "not the download limit: the check never started downloading");
  } finally {
    keeper.dispose();
  }
});

test("a channel change waits for the running check, then forgets the download and checks the new feed at once", async () => {
  // No hourly check in between: this stand-in's checks end only when told,
  // and a switch waits for any check that started meanwhile.
  const harness = makeKeeper(async () => undefined, { intervalMs: 60_000 });
  try {
    harness.keeper.downloaded(beta2);
    const order: string[] = [];
    const switching = harness.keeper.startOver(() => { order.push("switch"); return true; });
    await switching;
    assert.deepEqual(order, ["switch"]);
    assert.equal(harness.keeper.status().downloadedVersion, undefined);
    assert.ok(harness.log.includes("app-update-check-native"));
    // A check now runs: the next change waits for it.
    let switched = false;
    const next = harness.keeper.startOver(() => { switched = true; return true; });
    await wait(10);
    assert.equal(switched, false, "the old feed's answer comes first");
    harness.keeper.notAvailable();
    await next;
    assert.equal(switched, true);
    // A switch that leaves the feed as it was (Windows) changes nothing.
    harness.keeper.notAvailable();
    harness.keeper.downloaded(beta3);
    await harness.keeper.startOver(() => false);
    assert.equal(harness.keeper.status().downloadedVersion, "1.11.15-beta.3");
  } finally {
    harness.keeper.dispose();
  }
});

test("on the macOS rules, hours of checks after a download keep it ready, and Restart installs the newest", async () => {
  // A stand-in feed and native updater with Squirrel's rule: finding nothing,
  // or the same release again, clears the ready update.
  let latest = "1.11.15-beta.2";
  const urlOf = (version: string): string => `https://github.com/o/r/releases/download/v${version}/a.zip`;
  const fetchFeed = async (url: string): Promise<Response> => {
    const asked = url.split("/").pop()!;
    if ((compareVersions(latest, asked) ?? 0) <= 0) return new Response(null, { status: 204 });
    return Response.json({ name: `AccordAgents v${latest}`, url: urlOf(latest), downloadMs: 1 });
  };
  const events: Array<[string, unknown[]]> = [];
  const log: string[] = [];
  let keeper: ReturnType<typeof createLatestUpdateKeeper> | undefined;
  const native = createTestNativeUpdater({
    emit: (event, ...args) => {
      events.push([event, args]);
      if (event === "update-downloaded") keeper?.downloaded({ releaseName: args[2] as string, updateURL: args[4] as string });
      if (event === "update-not-available") keeper?.notAvailable();
      if (event === "error") keeper?.failed(String(args[0]));
    },
    log: (event) => { log.push(event); },
    quit: () => { log.push("quit"); },
    fetch: fetchFeed as typeof fetch
  });
  native.setFeedURL({ url: "http://feed/o/r/darwin-arm64/1.11.15-beta.1" });
  keeper = createLatestUpdateKeeper({
    check: () => native.checkForUpdates(),
    newerThan: (version) => queryNewerRelease({ url: `http://feed/o/r/darwin-arm64/${version}`, version, headers: {}, fetch: fetchFeed as unknown as FeedFetch }),
    intervalMs: 15,
    log: (event) => { log.push(event); }
  });
  try {
    await wait(30);
    assert.equal(keeper.status().downloadedVersion, "1.11.15-beta.2");
    await wait(100);
    assert.ok(!events.some(([event]) => event === "update-not-available"), "nothing cleared the ready update");
    latest = "1.11.15-beta.3";
    await keeper.ensureLatest();
    assert.equal(keeper.status().downloadedVersion, "1.11.15-beta.3");
    native.quitAndInstall();
    assert.ok(log.includes("quit"), "Restart installs, it does not fail with No update available");
    assert.ok(!events.some(([event]) => event === "error"));
  } finally {
    keeper.dispose();
  }
});

test("a channel switch that waited for a download checks the new feed after that check is over, not inside its event", async () => {
  // Found in the running app, 2026-11-30: Beta updates off and on again while
  // the stable release downloaded. The switch went on from inside the
  // update-downloaded event, while the native check was still running, and
  // its check was refused ("The command is disabled"): the beta came only
  // with the next hourly check.
  const latest: Record<string, string> = { stable: "1.11.14", beta: "1.11.15-beta.7" };
  const fetchFeed = async (url: string): Promise<Response> => {
    const [, channel, asked] = /\/(stable|beta)\/[^/]+\/([^/]+)$/.exec(url)!;
    if ((compareVersions(latest[channel], asked) ?? 0) <= 0) return new Response(null, { status: 204 });
    return Response.json({ name: `v${latest[channel]}`, url: `https://github.com/o/${channel}/releases/download/v${latest[channel]}/a.zip`, downloadMs: 20 });
  };
  const events: string[] = [];
  let keeper: ReturnType<typeof createLatestUpdateKeeper> | undefined;
  const native = createTestNativeUpdater({
    emit: (event, ...args) => {
      events.push(event === "error" ? `error: ${(args[0] as Error).message}` : event);
      if (event === "update-available") keeper?.available();
      if (event === "update-downloaded") keeper?.downloaded({ releaseName: args[2] as string, updateURL: args[4] as string });
      if (event === "update-not-available") keeper?.notAvailable();
      if (event === "error") keeper?.failed((args[0] as Error).message);
    },
    log: () => undefined,
    quit: () => undefined,
    fetch: fetchFeed as typeof fetch
  });
  native.setFeedURL({ url: "http://feed/stable/darwin-arm64/0.0.0" });
  keeper = createLatestUpdateKeeper({
    check: () => native.checkForUpdates(),
    newerThan: async () => undefined,
    intervalMs: 60_000,
    channelRetryMs: 10,
    log: () => undefined
  });
  try {
    await wait(5);
    // The stable download runs; the switch back to beta waits for it.
    await keeper.startOver(() => {
      native.setFeedURL({ url: "http://feed/beta/darwin-arm64/1.11.15-beta.3" });
      return true;
    });
    await wait(80);
    assert.ok(!events.some((event) => event.startsWith("error")), `no check refused: ${events.join(", ")}`);
    assert.equal(keeper.status().downloadedVersion, "1.11.15-beta.7", "the new feed's release, at once");
  } finally {
    keeper.dispose();
  }
});

test("a channel switch's check that fails is tried again soon, a few times, not only at the next hour", async () => {
  let checks = 0;
  const log: string[] = [];
  const keeper = createLatestUpdateKeeper({
    check: () => { checks += 1; },
    newerThan: async () => undefined,
    intervalMs: 60_000,
    channelRetryMs: 5,
    log: (event) => { log.push(event); }
  });
  try {
    keeper.notAvailable();
    await keeper.startOver(() => true);
    assert.equal(checks, 2);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      keeper.failed("offline");
      await wait(20);
    }
    assert.equal(checks, 2 + CHANNEL_CHECK_RETRIES, "retried, then left to the hourly check");
    // A new switch starts over, and a check that downloads ends the retries.
    await keeper.startOver(() => true);
    const afterSwitch = checks;
    keeper.downloaded(beta3);
    await wait(20);
    assert.equal(checks, afterSwitch);
  } finally {
    keeper.dispose();
  }
});

test("on the macOS rules, a check after a failed newer download deletes the ready one: it is no longer offered, and Restart never installs a deleted download", async () => {
  // Review, 2026-11-30: Squirrel skips its cleanup only while it awaits the
  // relaunch; a newer download that fails leaves it idle, and its next check
  // deletes the staged download while Electron still calls it ready.
  let latest = "1.11.15-beta.2";
  let failDownload = false;
  const urlOf = (version: string): string => `https://github.com/o/r/releases/download/v${version}/a.zip`;
  const fetchFeed = async (url: string): Promise<Response> => {
    const asked = url.split("/").pop()!;
    if ((compareVersions(latest, asked) ?? 0) <= 0) return new Response(null, { status: 204 });
    return Response.json({ name: `v${latest}`, url: urlOf(latest), downloadMs: 1, failDownload });
  };
  const log: string[] = [];
  let gone = 0;
  let keeper: ReturnType<typeof createLatestUpdateKeeper> | undefined;
  const native = createTestNativeUpdater({
    emit: (event, ...args) => {
      if (event === "update-available") keeper?.available();
      if (event === "update-downloaded") keeper?.downloaded({ releaseName: args[2] as string, updateURL: args[4] as string });
      if (event === "update-not-available") keeper?.notAvailable();
      if (event === "error") keeper?.failed((args[0] as Error).message);
    },
    log: (event) => { log.push(event); },
    quit: () => { log.push("quit"); },
    fetch: fetchFeed as typeof fetch
  });
  native.setFeedURL({ url: "http://feed/o/r/darwin-arm64/1.11.15-beta.1" });
  keeper = createLatestUpdateKeeper({
    check: () => native.checkForUpdates(),
    newerThan: (version) => queryNewerRelease({ url: `http://feed/o/r/darwin-arm64/${version}`, version, headers: {}, fetch: fetchFeed as unknown as FeedFetch }),
    intervalMs: 15,
    downloadTimeoutMs: 200,
    log: (event) => { log.push(event); },
    onDownloadGone: () => { gone += 1; }
  });
  try {
    await wait(30);
    assert.equal(keeper.status().downloadedVersion, "1.11.15-beta.2");
    latest = "1.11.15-beta.3";
    failDownload = true;
    // The hourly check finds beta.3; its download fails, beta.2 stays (Squirrel
    // skipped its cleanup), then the next check deletes beta.2.
    await wait(60);
    assert.ok(gone >= 1, "the deleted download is reported");
    assert.equal(keeper.status().downloadedVersion, undefined, "and no longer offered");
    // Once a download lands again, it is the one offered and installed.
    failDownload = false;
    await wait(60);
    assert.equal(keeper.status().downloadedVersion, "1.11.15-beta.3");
    native.quitAndInstall();
    assert.ok(log.includes("app-update-test-install"), "installs what is on disk");
    assert.ok(!log.includes("app-update-test-install-failed"));
  } finally {
    keeper.dispose();
  }
});

test("a download is refused as the other channel's only for that channel's repository, or for any other while a switch waits", async () => {
  const { otherChannelRelease } = await import("./appUpdater");
  const url = (repo: string): string => `https://github.com/${repo}/releases/download/v1.11.15-beta.3/a.zip`;
  assert.equal(otherChannelRelease(url(STABLE_UPDATE_REPO), BETA_UPDATE_REPO, false), true);
  assert.equal(otherChannelRelease(url(BETA_UPDATE_REPO), BETA_UPDATE_REPO, false), false);
  assert.equal(otherChannelRelease(url(BETA_UPDATE_REPO.toUpperCase()), BETA_UPDATE_REPO, false), false);
  // A renamed repository: every update would be refused.
  assert.equal(otherChannelRelease(url("someone/AccordAgents-Renamed"), STABLE_UPDATE_REPO, false), false);
  assert.equal(otherChannelRelease(url("someone/AccordAgents-Renamed"), STABLE_UPDATE_REPO, true), true);
  assert.equal(otherChannelRelease(undefined, STABLE_UPDATE_REPO, false), false);
  assert.equal(otherChannelRelease(undefined, STABLE_UPDATE_REPO, true), true);
});

test("a release's repository is read from its download address", async () => {
  const { releaseRepo } = await import("./appUpdater");
  assert.equal(releaseRepo("https://github.com/juliakrivchikova/AccordAgents-Beta-Releases/releases/download/v1.11.15-beta.3/a.zip"), BETA_UPDATE_REPO);
  assert.equal(releaseRepo("https://update.electronjs.org/o/r/win32-x64/1.11.13"), undefined);
  assert.equal(releaseRepo(undefined), undefined);
});
