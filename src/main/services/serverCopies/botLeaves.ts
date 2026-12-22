import type { AlertSettingsCopy } from "../../../shared/serverMove";
import type { CopyLink, CopyServer } from "./serverCopies";

/** Servers the computer left whose bot could not be stopped yet. */
const LEAVES_KEY = "server-settings-leaves";
/** A server gone that long is not tried any more. */
const LEAVE_GIVE_UP_MS = 30 * 24 * 60 * 60_000;

interface ClientState {
  clientState(key: string): Promise<string | undefined>;
  setClientState(key: string, value: string): Promise<void>;
}

interface Left extends CopyServer {
  since: string;
}

/** Stops the bot a server reads, when it is the one the computer takes
 *  along (a bot of the server's own stays). */
export async function stopBot(link: CopyLink, token: string): Promise<"stopped" | "none" | "unreachable"> {
  const there = await link.alerts<AlertSettingsCopy>({ action: "settings-copy" });
  // Not reached now (tried again later); refused or not known there: nothing of the copy's runs there.
  if (!there.ok) return there.error.code === "server_unavailable" ? "unreachable" : "none";
  if (there.value.telegram?.token !== token) return "none";
  const stopped = await link.alerts({ action: "telegram.disconnect" });
  return stopped.ok ? "stopped" : "unreachable";
}

/**
 * The servers the computer left while they could not be reached: their bot
 * is stopped once they answer again, or two servers would take turns at her
 * updates (her Got it among them). Tried in the background, about every
 * minute, through each server as it proved itself before.
 */
export class BotLeaves {
  private running?: Promise<void>;

  constructor(
    private readonly state: () => ClientState,
    private readonly log: (event: string, payload: Record<string, unknown>) => void
  ) {}

  async record(server: CopyServer): Promise<void> {
    if (!server.hubId) return;
    const left = (await this.list()).filter((item) => item.hubId !== server.hubId);
    await this.save([...left, { ...server, since: new Date().toISOString() }]);
    this.log("settings.copy.bot-leave-pending", { hubId: server.hubId });
  }

  /** The computer is back on that server: its bot reads there again. */
  async forget(hubId: string): Promise<void> {
    const left = await this.list();
    if (left.some((item) => item.hubId === hubId)) await this.save(left.filter((item) => item.hubId !== hubId));
  }

  /** One try at each server left, never two at once. */
  retry(link: CopyLink, currentHubId: string, token: string | undefined): void {
    this.running ??= this.retryNow(link, currentHubId, token)
      .catch((error: unknown) => this.log("settings.copy.bot-leave-error", { message: error instanceof Error ? error.message : String(error) }))
      .finally(() => { this.running = undefined; });
  }

  private async retryNow(link: CopyLink, currentHubId: string, token: string | undefined): Promise<void> {
    const done = new Set<string>();
    for (const server of await this.list()) {
      if (server.hubId === currentHubId) continue;
      const outcome = token ? await stopBot(link.reach(server), token) : "none";
      if (outcome !== "unreachable") this.log("settings.copy.telegram-left", { hubId: server.hubId, outcome, later: true });
      if (outcome !== "unreachable" || Date.now() - Date.parse(server.since) > LEAVE_GIVE_UP_MS) done.add(server.hubId!);
    }
    // Read again: a server left meanwhile stays on the list.
    if (done.size) await this.save((await this.list()).filter((item) => !done.has(item.hubId!)));
  }

  private async list(): Promise<Left[]> {
    try {
      const parsed = JSON.parse(await this.state().clientState(LEAVES_KEY) || "[]") as Left[];
      return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.url === "string" && typeof item.hubId === "string") : [];
    } catch {
      return [];
    }
  }

  private save(left: Left[]): Promise<void> {
    return this.state().setClientState(LEAVES_KEY, left.length ? JSON.stringify(left) : "");
  }
}
