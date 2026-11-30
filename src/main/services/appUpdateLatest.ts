/**
 * Keeps a downloaded update the newest one.
 *
 * Electron's native updater is asked every hour until an update is downloaded.
 * After that it must not be asked when nothing newer exists: on macOS a check
 * that finds nothing new (the same release again, which Squirrel's conditional
 * download answers "already have it") clears Electron's note that an update is
 * ready, and Restart then fails with "No update available, can't quit and
 * install" (the User's desktop, 2026-10-29). Until now the checks simply
 * stopped at the download, so a version downloaded in the morning was what
 * Restart installed in the evening, however many came out in between (the
 * User, 2026-11-30: beta.1, .2 and .3 in one day, one restart each).
 *
 * So once an update is downloaded, the feed itself is asked over HTTP whether
 * anything is newer than that download: update.electronjs.org, given the
 * downloaded version in place of the running one, answers 204 when nothing is
 * and the newer release otherwise. Only then is the native updater asked, and
 * it downloads that release (update-downloaded comes again with its name).
 * The same question is asked right before every restart for an update; when
 * it cannot be answered, what is downloaded installs.
 */

/** The parts of a semantic version compared here. */
interface ParsedVersion {
  core: [number, number, number];
  prerelease: string[];
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersion(version: string): ParsedVersion | undefined {
  const match = VERSION_PATTERN.exec(version.trim());
  if (!match) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : []
  };
}

/** Semantic version order (1.11.15-beta.3 < 1.11.15-beta.10 < 1.11.15);
 *  undefined when either is not a version. */
export function compareVersions(left: string, right: string): number | undefined {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return undefined;
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length === 0 ? 1 : -1;
  }
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) < Number(y) ? -1 : 1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** A beta or other pre-release ("1.11.15-beta.3"). */
export function isPrerelease(version: string): boolean {
  return (parseVersion(version)?.prerelease.length ?? 0) > 0;
}

const RELEASE_TAG_IN_URL = /\/releases\/download\/v?(\d+\.\d+\.\d+[^/]*)\//;
const VERSION_IN_TEXT = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]*[0-9A-Za-z])?)/;

/** The version of a release as the update service names it: the tag in its
 *  download address ("…/releases/download/v1.11.15-beta.3/…"), else the
 *  version in its name ("AccordAgents v1.11.15-beta.3"; on Windows the name
 *  is the bare version). */
export function releaseVersion(release: { releaseName?: string; updateURL?: string }): string | undefined {
  const fromUrl = release.updateURL ? RELEASE_TAG_IN_URL.exec(release.updateURL)?.[1] : undefined;
  if (fromUrl && parseVersion(fromUrl)) return fromUrl;
  const fromName = release.releaseName ? VERSION_IN_TEXT.exec(release.releaseName)?.[1] : undefined;
  return fromName && parseVersion(fromName) ? fromName : undefined;
}

export interface NewerRelease {
  /** Its version, when the answer names one. */
  version?: string;
  name?: string;
}

export interface FeedResponse {
  status: number;
  json: () => Promise<unknown>;
}

/** Fetches the feed; given so a test can stand in for the network. */
export type FeedFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<FeedResponse>;

export const FEED_QUERY_TIMEOUT_MS = 15_000;

/**
 * Asks the update service for a release newer than `version`: undefined when
 * there is none (204), the release when there is (200). Anything else throws,
 * so a failed question never reads as "nothing newer" or as "newer".
 */
export async function queryNewerRelease(options: {
  /** The feed address for `version`: updateFeedUrl with that version. */
  url: string;
  version: string;
  headers: Record<string, string>;
  fetch: FeedFetch;
  timeoutMs?: number;
}): Promise<NewerRelease | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? FEED_QUERY_TIMEOUT_MS);
  try {
    const response = await options.fetch(options.url, { headers: { ...options.headers, Accept: "application/json" }, signal: controller.signal });
    if (response.status === 204) return undefined;
    if (response.status !== 200) throw new Error(`The update service answered ${response.status}.`);
    const body = await response.json() as { name?: unknown; url?: unknown };
    const name = typeof body?.name === "string" ? body.name : undefined;
    const url = typeof body?.url === "string" ? body.url : undefined;
    if (!url) throw new Error("The update service named no download.");
    const offered = releaseVersion({ releaseName: name, updateURL: url });
    // The service compares versions itself; this only refuses an answer that
    // is plainly not newer, which a native check would then "find" again and
    // so clear the ready update.
    if (offered && (compareVersions(offered, options.version) ?? 1) <= 0) return undefined;
    return { version: offered, name };
  } finally {
    clearTimeout(timer);
  }
}

export interface DownloadedRelease {
  releaseName?: string;
  releaseNotes?: string;
  updateURL?: string;
}

/** What the update keeper is doing, as the User's button shows it. */
export interface LatestUpdateStatus {
  /** The version downloaded and ready to install, if any. */
  downloadedVersion?: string;
  /** Making sure of the newest before a restart: asking the feed, or
   *  downloading a newer release. */
  preparing: boolean;
}

export interface LatestUpdateKeeperOptions {
  /** Asks the native updater to check, which downloads what it finds. */
  check: () => void;
  /** Asks the feed for a release newer than `version`; throws when it cannot
   *  tell. */
  newerThan: (version: string) => Promise<NewerRelease | undefined>;
  intervalMs: number;
  log: (event: string, payload: Record<string, unknown>) => void;
  /** How long a restart waits for a newer download before installing what is
   *  there. */
  downloadTimeoutMs?: number;
  /** A native check that has said nothing for this long counts as ended:
   *  one lost event must not stop every later check. A check that has found
   *  a release and is downloading it gets downloadStaleMs instead: a second
   *  check under a slow download is refused by Squirrel, and that refusal
   *  would read as the end of the download. */
  checkStaleMs?: number;
  downloadStaleMs?: number;
  /** How often a wait for a check looks whether it went stale. */
  stalePollMs?: number;
  /** How soon a channel switch's check that failed is tried again. */
  channelRetryMs?: number;
  /** The download is gone from disk: the native check just started deletes
   *  it (see `staged` below). Nothing may be offered or installed until the
   *  next download lands. */
  onDownloadGone?: () => void;
  onStatus?: (status: LatestUpdateStatus) => void;
}

export interface LatestUpdateKeeper {
  /** The native updater's events. */
  available: () => void;
  downloaded: (release: DownloadedRelease) => void;
  notAvailable: () => void;
  failed: (message: string) => void;
  /** Right before a restart for an update: downloads anything newer than what
   *  is downloaded, then resolves. Never rejects; a question that fails, or a
   *  download that does not finish in time, leaves what is downloaded. */
  ensureLatest: () => Promise<void>;
  /** The update channel changed: what is downloaded came from the other
   *  feed and is no longer wanted. Waits for a running native check to end
   *  (its answer belongs to the old feed), calls `switchFeed` and, when it
   *  pointed the updater elsewhere, forgets the download and checks the new
   *  feed at once. Calls are taken in order. */
  startOver: (switchFeed: () => boolean) => Promise<void>;
  status: () => LatestUpdateStatus;
  dispose: () => void;
}

export const LATEST_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
export const NATIVE_CHECK_STALE_MS = 30 * 60_000;
export const NATIVE_DOWNLOAD_STALE_MS = 2 * 60 * 60_000;
const STALE_POLL_MS = 30_000;
/** A channel switch's check that fails (offline for a moment, or refused
 *  while the native updater finishes the check before it) is tried again
 *  this many times, so her switch does not wait for the next hour. */
export const CHANNEL_CHECK_RETRIES = 3;
const CHANNEL_RETRY_MS = 30_000;
/** Squirrel's answer to a check asked while another runs: nothing ran. */
const REFUSED_CHECK = /command is disabled/i;

export function createLatestUpdateKeeper(options: LatestUpdateKeeperOptions): LatestUpdateKeeper {
  let downloadedVersion: string | undefined;
  /** Something is downloaded, its version known or not. */
  let hasDownload = false;
  let versionUnknownLogged = false;
  /** When the native check now running was asked for. */
  let nativeCheckSince: number | undefined;
  /** The running check found a release and is downloading it. */
  let nativeDownloading = false;
  /** Why the running native check was asked for. */
  let nativeReason: string | undefined;
  /** Squirrel still holds the download for install. A check after a
   *  download skips Squirrel's cleanup only while Squirrel is awaiting the
   *  relaunch; one that ends without a new download (a failed newer
   *  download) leaves it idle, and its next check deletes the staged
   *  download before it asks the network (SQRLUpdater pruneUpdateDirectories). */
  let staged = false;
  /** Tries left for the check of the last channel switch. */
  let channelRetriesLeft = 0;
  let channelRetry: ReturnType<typeof setTimeout> | undefined;
  /** How the last native check ended. */
  let lastOutcome: "downloaded" | "not-available" | "failed" | undefined;
  const settleWaiters = new Set<() => void>();
  let ensuring: Promise<void> | undefined;
  let freshCheck: Promise<void> | undefined;
  let switching: Promise<void> = Promise.resolve();
  let disposed = false;

  const status = (): LatestUpdateStatus => ({
    ...(downloadedVersion ? { downloadedVersion } : {}),
    preparing: Boolean(ensuring)
  });
  const emit = (): void => { options.onStatus?.(status()); };

  const nativeCheckRunning = (): boolean => {
    if (nativeCheckSince === undefined) return false;
    const staleMs = nativeDownloading ? (options.downloadStaleMs ?? NATIVE_DOWNLOAD_STALE_MS) : (options.checkStaleMs ?? NATIVE_CHECK_STALE_MS);
    if (Date.now() - nativeCheckSince < staleMs) return true;
    options.log("app-update-check-stale", { afterMs: Date.now() - nativeCheckSince, downloading: nativeDownloading });
    nativeCheckSince = undefined;
    nativeDownloading = false;
    return false;
  };

  const settled = (outcome: "downloaded" | "not-available" | "failed", refused = false): void => {
    const reason = nativeReason;
    // A refused check never ran (Squirrel's command was busy): Squirrel's
    // state is as it was.
    if (outcome !== "downloaded" && !refused) staged = false;
    lastOutcome = outcome;
    nativeCheckSince = undefined;
    nativeDownloading = false;
    nativeReason = undefined;
    if (outcome === "failed" && reason === "channel" && channelRetriesLeft > 0 && !disposed) {
      channelRetriesLeft -= 1;
      clearTimeout(channelRetry);
      channelRetry = setTimeout(() => {
        channelRetry = undefined;
        if (disposed || hasDownload || nativeCheckRunning()) return;
        nativeCheck("channel", { retry: CHANNEL_CHECK_RETRIES - channelRetriesLeft });
      }, options.channelRetryMs ?? CHANNEL_RETRY_MS);
      channelRetry.unref?.();
    } else if (outcome !== "failed") {
      channelRetriesLeft = 0;
    }
    for (const waiter of [...settleWaiters]) waiter();
  };

  const nativeCheck = (reason: string, payload: Record<string, unknown> = {}): void => {
    if (hasDownload && !staged) {
      // This check deletes the download before it asks for the newer one:
      // until that one lands, there is nothing to offer or install.
      options.log("app-update-download-gone", { downloadedVersion: downloadedVersion ?? null, reason });
      downloadedVersion = undefined;
      hasDownload = false;
      emit();
      options.onDownloadGone?.();
    }
    nativeCheckSince = Date.now();
    nativeDownloading = false;
    nativeReason = reason;
    options.log("app-update-check-native", { reason, ...payload });
    try {
      options.check();
    } catch (error) {
      options.log("app-update-check-error", { message: error instanceof Error ? error.message : String(error) });
      settled("failed");
    }
  };

  /** Resolves when the running native check ends, or after `timeoutMs`
   *  (true when it ended). */
  const waitForNativeCheck = (timeoutMs: number): Promise<boolean> => {
    if (!nativeCheckRunning()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ended: boolean): void => {
        clearTimeout(timer);
        clearInterval(stalePoll);
        settleWaiters.delete(onSettled);
        resolve(ended);
      };
      const onSettled = (): void => done(true);
      const timer = setTimeout(() => done(false), timeoutMs);
      timer.unref?.();
      // A check gone stale (an event lost) ends the wait too, by the limit
      // of its stage: checking or downloading.
      const stalePoll = setInterval(() => { if (!nativeCheckRunning()) done(true); }, options.stalePollMs ?? STALE_POLL_MS);
      stalePoll.unref?.();
      settleWaiters.add(onSettled);
    });
  };

  /** Asks the feed for a release newer than the download and, when there is
   *  one, has the native updater download it. Resolves with whether it was
   *  asked to; throws when the feed could not tell. */
  const downloadNewer = async (reason: string): Promise<boolean> => {
    const version = downloadedVersion;
    if (!version) return false;
    const newer = await options.newerThan(version);
    if (disposed) return false;
    if (!newer) {
      options.log("app-update-latest-confirmed", { reason, downloadedVersion: version });
      return false;
    }
    // Asked meanwhile (the hour came round during a restart's question).
    if (nativeCheckRunning() || downloadedVersion !== version) return true;
    nativeCheck(reason, { downloadedVersion: version, newerVersion: newer.version ?? null, newerName: newer.name ?? null });
    return true;
  };

  const tick = (): void => {
    if (disposed || nativeCheckRunning()) return;
    if (!hasDownload) {
      nativeCheck("interval");
      return;
    }
    // A download whose version is not known cannot be compared with the
    // feed: it stays as it is, as before, rather than risk clearing it.
    if (!downloadedVersion) return;
    if (freshCheck || ensuring) return;
    freshCheck = downloadNewer("interval")
      .then(() => undefined)
      .catch((error: unknown) => {
        options.log("app-update-latest-check-failed", { reason: "interval", message: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => { freshCheck = undefined; });
  };

  tick();
  const timer = setInterval(tick, options.intervalMs);
  timer.unref?.();

  return {
    available: () => {
      // A download from a check this keeper did not ask for (none should
      // exist) is waited for all the same.
      nativeCheckSince ??= Date.now();
      nativeDownloading = true;
    },
    downloaded: (release) => {
      const version = releaseVersion(release);
      if (!version && !versionUnknownLogged) {
        versionUnknownLogged = true;
        // Without its version nothing can be compared with it: the update
        // stays as it is, and no later check risks clearing it.
        options.log("app-update-version-unknown", { releaseName: release.releaseName ?? null, updateURL: release.updateURL ?? null });
      }
      downloadedVersion = version;
      hasDownload = true;
      staged = true;
      settled("downloaded");
      emit();
    },
    notAvailable: () => {
      if (downloadedVersion) {
        // On macOS this clears the ready update: say so, for the next Restart
        // that fails.
        options.log("app-update-not-available-after-download", { downloadedVersion });
      }
      settled("not-available");
    },
    failed: (message) => { settled("failed", REFUSED_CHECK.test(message)); },
    ensureLatest: () => {
      if (ensuring) return ensuring;
      const timeoutMs = options.downloadTimeoutMs ?? LATEST_DOWNLOAD_TIMEOUT_MS;
      ensuring = (async () => {
        if (!downloadedVersion) return;
        const started = Date.now();
        options.log("app-update-latest-check", { downloadedVersion });
        // A check already under way (the hourly one found a newer release)
        // is waited for: restarting now would install the older download.
        if (!(await waitForNativeCheck(timeoutMs))) {
          options.log("app-update-latest-timeout", { downloadedVersion: downloadedVersion ?? null, stage: "running-check" });
          return;
        }
        if (freshCheck) await freshCheck;
        let asked = false;
        try {
          asked = await downloadNewer("restart");
        } catch (error) {
          options.log("app-update-latest-check-failed", { reason: "restart", message: error instanceof Error ? error.message : String(error) });
          return;
        }
        if (!asked) return;
        lastOutcome = undefined;
        const ended = await waitForNativeCheck(Math.max(0, timeoutMs - (Date.now() - started)));
        options.log(ended ? "app-update-latest-ready" : "app-update-latest-timeout", {
          downloadedVersion: downloadedVersion ?? null, stage: "download", ...(ended ? { outcome: lastOutcome ?? null } : {})
        });
      })().finally(() => {
        ensuring = undefined;
        emit();
      });
      emit();
      return ensuring;
    },
    startOver: (switchFeed) => {
      const run = async (): Promise<void> => {
        // As long as a live download may take: switching under it would let
        // the old feed's release land after the new feed's check. The wait
        // ends inside the native updater's event, while its check is still
        // finishing: the switch goes on once that event is over (a check
        // asked from inside it is refused), and waits again for a check
        // started meanwhile.
        do {
          if (!(await waitForNativeCheck(options.downloadStaleMs ?? NATIVE_DOWNLOAD_STALE_MS))) {
            options.log("app-update-latest-timeout", { stage: "channel-change" });
            break;
          }
          await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
        } while (!disposed && nativeCheckRunning());
        if (disposed || !switchFeed()) return;
        // The new feed's native updater deletes the old download on its first
        // check, which is the next line.
        downloadedVersion = undefined;
        hasDownload = false;
        staged = false;
        clearTimeout(channelRetry);
        channelRetry = undefined;
        channelRetriesLeft = CHANNEL_CHECK_RETRIES;
        emit();
        nativeCheck("channel");
      };
      switching = switching.then(run, run);
      return switching;
    },
    status,
    dispose: () => {
      disposed = true;
      clearInterval(timer);
      clearTimeout(channelRetry);
      settled("failed");
    }
  };
}

/** The interval a test run may shorten (ACCORDAGENTS_UPDATE_CHECK_INTERVAL_MS,
 *  never under ten seconds); the hour otherwise. */
export function updateCheckIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const asked = Number(env.ACCORDAGENTS_UPDATE_CHECK_INTERVAL_MS);
  return Number.isFinite(asked) && asked >= 10_000 ? asked : UPDATE_CHECK_INTERVAL_MS;
}

/** How often the update service is asked for a newer version. */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
