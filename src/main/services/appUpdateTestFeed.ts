import type { NativeUpdater } from "./appUpdater";

/**
 * A stand-in for Electron's native updater, for end-to-end runs of an
 * unpackaged build against a local feed (ACCORDAGENTS_TEST_UPDATE_FEED; a
 * packaged app never uses it: testUpdateFeedHost). Real installs need signed
 * release builds, so this is how the Update button, the questions and the
 * freshness checks are exercised in the running app.
 *
 * It keeps the macOS native updater's rules that matter here, so a test sees
 * what the User's Mac would do:
 * - a check that finds nothing, or finds the release it already downloaded
 *   (Squirrel's conditional download), clears the ready update, and the next
 *   quitAndInstall fails with Electron's own "No update available" error;
 * - a check while another runs fails, as Squirrel's command does;
 * - a check that ends without a new download leaves Squirrel idle, and the
 *   next check deletes the staged download before it asks the network: the
 *   ready flag stays set, so a later quitAndInstall "installs" a download
 *   that is gone (logged as app-update-test-install-failed);
 * - events go out on Electron's autoUpdater, so the app's own listeners
 *   (logging, the restart that failed) hear them.
 *
 * The feed answers like update.electronjs.org: 204, or JSON with name, notes
 * and url; an optional downloadMs says how long the download takes, and
 * failDownload makes the download fail.
 */
export function createTestNativeUpdater(options: {
  emit: (event: string, ...args: unknown[]) => void;
  log: (event: string, payload: Record<string, unknown>) => void;
  quit: () => void;
  fetch?: typeof fetch;
}): NativeUpdater {
  const fetchFeed = options.fetch ?? fetch;
  let feedUrl: string | undefined;
  let headers: Record<string, string> = {};
  let ready = false;
  let downloadedUrl: string | undefined;
  let lastDownloadUrl: string | undefined;
  let checking = false;
  /** Squirrel is awaiting the relaunch with a download staged. */
  let awaitingRelaunch = false;
  /** The staged download was deleted by a later check's cleanup. */
  let stagedGone = false;

  const check = async (): Promise<void> => {
    if (!awaitingRelaunch && downloadedUrl) {
      // Squirrel's housekeeping: an idle updater deletes staged downloads.
      downloadedUrl = undefined;
      stagedGone = true;
    }
    awaitingRelaunch = false;
    const response = await fetchFeed(feedUrl!, { headers });
    if (response.status === 204) {
      ready = false;
      options.emit("update-not-available");
      return;
    }
    if (response.status !== 200) throw new Error(`Update check failed: the server answered ${response.status}.`);
    const body = await response.json() as { name?: string; notes?: string; url?: string; downloadMs?: number; failDownload?: boolean };
    if (!body.url) throw new Error("Update check failed: no url.");
    if (body.url === lastDownloadUrl) {
      // Squirrel's conditional download: "already have it", reported as no
      // update, which clears the ready one.
      ready = false;
      options.emit("update-not-available");
      return;
    }
    options.emit("update-available");
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(body.downloadMs ?? 3000))));
    if (body.failDownload) throw new Error("The download failed.");
    lastDownloadUrl = body.url;
    downloadedUrl = body.url;
    stagedGone = false;
    awaitingRelaunch = true;
    ready = true;
    options.emit("update-downloaded", {}, body.notes ?? "", body.name ?? "", new Date(), body.url);
  };

  return {
    setFeedURL: (feed) => {
      feedUrl = feed.url;
      headers = feed.headers ?? {};
      // A new native updater keeps no memory of what it downloaded, and is
      // idle: its first check deletes the staged download.
      lastDownloadUrl = undefined;
      awaitingRelaunch = false;
    },
    checkForUpdates: () => {
      if (!feedUrl) {
        options.emit("error", new Error("Update URL is not set"));
        return;
      }
      if (checking) {
        options.emit("error", new Error("The command is disabled and cannot be executed"));
        return;
      }
      checking = true;
      options.emit("checking-for-update");
      void check()
        .catch((error: unknown) => { options.emit("error", error instanceof Error ? error : new Error(String(error))); })
        .finally(() => { checking = false; });
    },
    quitAndInstall: () => {
      if (!ready) {
        options.emit("error", new Error("No update available, can't quit and install"));
        return;
      }
      if (stagedGone || !downloadedUrl) {
        // Electron still thinks an update is ready; ShipIt finds no bundle.
        options.log("app-update-test-install-failed", { reason: "the staged download was deleted" });
        options.quit();
        return;
      }
      options.log("app-update-test-install", { url: downloadedUrl });
      options.emit("before-quit-for-update");
      options.quit();
    }
  };
}
