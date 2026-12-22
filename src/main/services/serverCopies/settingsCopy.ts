import type { AlertSettingsCarried, AlertSettingsCopy, SearchKeyCopy } from "../../../shared/serverMove";
import { isUnknownMemoryAction } from "../../../shared/memory";
import { BotLeaves, stopBot } from "./botLeaves";
import type { CopyLink, CopyOutcome, ServerCopy } from "./serverCopies";

/** The copy itself, sealed with the system's secret store (it holds the
 *  bot token, the Twilio keys and the OpenAI key). */
const COPY_KEY = "server-settings-copy";
/** That the copy was put on a server (once each). */
const MOVED_KEY = (hubId: string) => `server-settings-moved:${hubId}`;

interface ClientState {
  clientState(key: string): Promise<string | undefined>;
  setClientState(key: string, value: string): Promise<void>;
}

/** The system's secret store (Electron's safeStorage). */
export interface Sealer {
  available(): boolean;
  seal(text: string): string;
  open(sealed: string): string;
}

interface Kept {
  /** The server it was read from. */
  from: string;
  alerts?: AlertSettingsCopy;
  searchKey?: SearchKeyCopy;
}

/**
 * The computer's copy of the settings only the server keeps: urgent alerts
 * (the Telegram bot and her chat, the Twilio account and numbers, the wait)
 * and the OpenAI key for search by meaning. They move with the chats to
 * another server (the User, 2026-12-22: the alert about a failed job went
 * nowhere after a move), where that server has none of them. Without the
 * system's secret store nothing is kept, so no key ever sits here in plain.
 */
export class SettingsCopy implements ServerCopy {
  readonly name = "settings";
  private chain: Promise<unknown> = Promise.resolve();
  private readonly leaves: BotLeaves;

  constructor(
    private readonly state: () => ClientState,
    private readonly sealer: Sealer,
    private readonly log: (event: string, payload: Record<string, unknown>) => void = () => undefined
  ) {
    this.leaves = new BotLeaves(state, log);
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async needsMove(hubId: string): Promise<boolean> {
    return !await this.state().clientState(MOVED_KEY(hubId));
  }

  sync(link: CopyLink, hubId: string): Promise<CopyOutcome> {
    return this.serialize(async () => {
      if (!this.sealer.available()) return "ok";
      const before = await this.kept();
      const alerts = await link.alerts<AlertSettingsCopy>({ action: "settings-copy" });
      if (!alerts.ok && alerts.error.code === "access_denied") return "denied";
      const key = await link.memory<SearchKeyCopy | Record<string, never>>({ action: "semantic-key-copy" });
      // What a server could not say (older than the app, not reached, no
      // search by meaning) stays as it was read before, never dropped for it.
      const next: Kept = {
        from: hubId,
        ...(alerts.ok ? (hasAlerts(alerts.value) ? { alerts: alerts.value } : {}) : before?.alerts ? { alerts: before.alerts } : {}),
        ...(key.ok ? ("openAiKey" in key.value && key.value.openAiKey ? { searchKey: key.value as SearchKeyCopy } : {}) : before?.searchKey ? { searchKey: before.searchKey } : {})
      };
      if (!alerts.ok || !key.ok) {
        this.log("settings.copy.sync-partial", {
          ...(alerts.ok ? {} : { alerts: alerts.error.message.slice(0, 200) }), ...(key.ok ? {} : { key: key.error.message.slice(0, 200) })
        });
      }
      if (JSON.stringify(next) !== JSON.stringify(before)) await this.state().setClientState(COPY_KEY, this.sealer.seal(JSON.stringify(next)));
      this.leaves.retry(link, hubId, next.alerts?.telegram?.token);
      return "ok";
    });
  }

  /** Puts the copy on a server this computer links to for the first time
   *  (or again, after it left): only what it has none of, so the bot the
   *  computer stopped there on leaving comes back. A server older than the
   *  app is asked again at the next read. */
  moveTo(link: CopyLink, hubId: string): Promise<CopyOutcome> {
    return this.serialize(async () => {
      if (await this.state().clientState(MOVED_KEY(hubId))) return "ok";
      await this.leaves.forget(hubId);
      const kept = this.sealer.available() ? await this.kept() : undefined;
      if (kept) {
        if (kept.alerts) {
          const carried = await link.alerts<AlertSettingsCarried>({ action: "settings-carry", copy: kept.alerts });
          if (!carried.ok) {
            this.log("settings.copy.move-failed", { part: "alerts", code: carried.error.code, message: carried.error.message.slice(0, 200) });
            return carried.error.code === "access_denied" ? "denied" : "failed";
          }
          this.log("settings.copy.alerts-moved", { ...carried.value });
          // Where Twilio reaches this server, as Settings → Alerts says it
          // (a key press confirms a call only with it).
          if (carried.value.phone) {
            const said = await link.alerts({ action: "public-url", ...(/^https:\/\//.test(link.server.url) ? { url: link.server.url } : {}) });
            if (!said.ok) this.log("settings.copy.public-url-failed", { message: said.error.message.slice(0, 200) });
          }
        }
        if (kept.searchKey) {
          const carried = await link.memory<{ carried: boolean }>({ action: "semantic-key-carry", copy: kept.searchKey });
          // A server that does not search by meaning takes no key; one older
          // than the app is asked again.
          if (!carried.ok && (carried.error.code !== "invalid_request" || isUnknownMemoryAction(carried))) {
            this.log("settings.copy.move-failed", { part: "search-key", code: carried.error.code, message: carried.error.message.slice(0, 200) });
            return carried.error.code === "access_denied" ? "denied" : "failed";
          }
          this.log("settings.copy.search-key-moved", { carried: carried.ok && carried.value.carried });
        }
      }
      await this.state().setClientState(MOVED_KEY(hubId), new Date().toISOString());
      return "ok";
    });
  }

  /**
   * The computer leaves this server: the bot the copy takes along stops
   * reading there (a bot of this server's own stays), or two servers would
   * take turns at her updates (her Got it among them). A server that does
   * not answer now is tried again later. The copy goes back there if the
   * computer returns.
   */
  leave(link: CopyLink, hubId: string): Promise<void> {
    return this.serialize(async () => {
      await this.state().setClientState(MOVED_KEY(hubId), "");
      const token = this.sealer.available() ? (await this.kept())?.alerts?.telegram?.token : undefined;
      if (!token) return;
      const outcome = await stopBot(link, token);
      this.log("settings.copy.telegram-left", { hubId, outcome });
      if (outcome === "unreachable") await this.leaves.record(link.server);
    });
  }

  private async kept(): Promise<Kept | undefined> {
    const sealed = await this.state().clientState(COPY_KEY);
    if (!sealed) return undefined;
    try {
      const parsed = JSON.parse(this.sealer.open(sealed)) as Kept;
      return parsed && typeof parsed.from === "string" ? parsed : undefined;
    } catch (error) {
      this.log("settings.copy.unreadable", { message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      return undefined;
    }
  }
}

function hasAlerts(copy: AlertSettingsCopy): boolean {
  return Boolean(copy.telegram || copy.phone || copy.waitMinutes !== undefined);
}
