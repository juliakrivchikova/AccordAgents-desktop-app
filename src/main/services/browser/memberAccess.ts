import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeChatAgentMode, normalizeChatAgentPermissions, runsCommandsWithoutAsking } from "../../../shared/agentPermissions";
import { browserSite, isLocalHost, withoutSignIn } from "../../../shared/browser";
import { BROWSER_PERMISSION_TOOL } from "../../../shared/toolPermissionScope";
import type { AppMcpActor } from "../appMcp";
import { isPathInside } from "../repoFile";
import { abortable } from "./abortable";
import { siteName } from "./toolTexts";

const TURNED_OFF = "User turned the browser off for members (Settings → General).";

/** A card the User answers: `behavior` "allow", or why not in `message`. */
export type AskUser = (actor: AppMcpActor, request: { tool_name: string; input: Record<string, unknown>; reason?: string }, signal?: AbortSignal) => Promise<Record<string, unknown>>;

export interface MemberAccessDependencies {
  /** Whether the User lets members use the browser now. */
  offered(): boolean;
  /** Whether the turn still runs. */
  turnRuns(runId: string | undefined): boolean;
  /** Sites every member opens without asking (Settings → General). */
  allowedSites(): readonly string[];
  /** The User's leaves for the whole chat: whether one covers a page's site. */
  allowedInChat(actor: AppMcpActor): Promise<(url: string) => boolean>;
  askUser: AskUser;
}

interface CardAnswer {
  allowed: boolean;
  reason: string;
  /** Its call ended before the User answered: another call may ask again. */
  abandoned: boolean;
}

/** The sites the User allowed a member for one of its turns. */
interface TurnLeave {
  runId: string | undefined;
  /** Whether the turn ran as she allowed them. */
  running: boolean;
  sites: Set<string>;
}

/** What a tab shows now: its page and the local files in the page's frames. */
export interface ShownPage {
  url: string;
  files: readonly string[];
}

/** Any site without a card: a mode that asks nothing, for a member that may
 *  use the web. A page is used with the User's sign-ins, so not in Codex's Plan. */
function usesSitesWithoutAsking(actor: AppMcpActor): boolean {
  const mode = normalizeChatAgentMode(actor.agentMode);
  const rights = normalizeChatAgentPermissions(actor.runPermissions);
  return (mode === "auto" || mode === "full-access") && !rights.codexPlanMode && rights.webAccess;
}

function isProjectFile(url: string, root: string): boolean {
  try {
    return isPathInside(realpathSync(root), realpathSync(fileURLToPath(url)));
  } catch {
    return false;
  }
}

/** Whether a member may use the browser and the page in front of it, and what
 *  it asks the User about: the pages are hers, with her sign-ins. */
export class MemberAccess {
  /** By the turn's key. */
  private readonly turnLeaves = new Map<string, TurnLeave>();
  /** Those she allowed it for the whole chat, as its latest turn found them. */
  private readonly chatLeaves = new Map<string, { runId: string | undefined; allows: (url: string) => boolean }>();
  /** Cards open now, so calls made at once share one. */
  private readonly asking = new Map<string, Promise<CardAnswer>>();

  constructor(private readonly deps: MemberAccessDependencies) {}

  /** Reads the User's leaves for the whole chat, once a turn: `mayUse` goes by them. */
  async readChatLeaves(actor: AppMcpActor): Promise<void> {
    const key = memberKey(actor);
    const known = this.chatLeaves.get(key);
    if (known && known.runId === actor.runId) return;
    this.chatLeaves.set(key, { runId: actor.runId, allows: await this.deps.allowedInChat(actor) });
  }

  /** Why members may do nothing in the browser now. */
  turnedOff(): string | undefined {
    return this.deps.offered() ? undefined : TURNED_OFF;
  }

  requireOffered(): void {
    const turnedOff = this.turnedOff();
    if (turnedOff) throw new Error(turnedOff);
  }

  /** Why the member may not act on what a tab shows now, or be told of it: the
   *  one rule for each command to a page and each answer about it. */
  refusal(actor: AppMcpActor, { url, files }: ShownPage, root: string): string | undefined {
    const turnedOff = this.turnedOff();
    if (turnedOff) return turnedOff;
    if (!this.mayUse(actor, url, root)) return `The page went to ${siteName(url)} meanwhile, so the rest was not done. Call again to go on there.`;
    if (!files.every((file) => this.mayUse(actor, file, root))) return "The page shows a file from outside this chat's project in a frame, so nothing more is done on it.";
    return undefined;
  }

  /** Whether an address is one the member may use without a card. */
  mayUse(actor: AppMcpActor, url: string, root: string): boolean {
    if (url === "" || url === "about:blank") return true;
    const parsed = new URL(url);
    if (parsed.protocol === "file:") {
      return normalizeChatAgentMode(actor.agentMode) === "full-access" || isProjectFile(url, root);
    }
    const site = browserSite(url);
    return site !== undefined && (isLocalHost(parsed.hostname) || usesSitesWithoutAsking(actor)
      || this.deps.allowedSites().includes(site) || this.inTurnLeaves(actor, site) || this.inChatLeaves(actor, url));
  }

  /** Lets the member at the page, after the User's leave where it needs it; throws without it. */
  async requirePage(actor: AppMcpActor, url: string, root: string, signal?: AbortSignal): Promise<void> {
    this.requireOffered();
    if (this.mayUse(actor, url, root)) return;
    const site = browserSite(url);
    if (!site) throw new Error("Only files of this chat's project can be opened in the browser.");
    const answer = await this.askAboutSite(actor, site, url, signal);
    if (!answer.allowed) throw new Error(`User did not let you use ${site} in the browser. ${answer.reason}`.trim());
    this.allowForTurn(actor, site);
  }

  private allowForTurn(actor: AppMcpActor, site: string): void {
    const key = turnKey(actor);
    const { runId } = actor;
    const running = this.deps.turnRuns(runId);
    const known = this.turnLeaves.get(key);
    const sites = known?.running === running ? known.sites : new Set<string>();
    // Those that ended with their turn go.
    for (const [other, leave] of this.turnLeaves) if (leave.running && !this.deps.turnRuns(leave.runId)) this.turnLeaves.delete(other);
    this.turnLeaves.set(key, { runId, running, sites: sites.add(site) });
  }

  /** A leave ends with its turn; what the member left working in the
   *  background asks again, and one given then holds for that work. */
  private inTurnLeaves(actor: AppMcpActor, site: string): boolean {
    const leave = this.turnLeaves.get(turnKey(actor));
    return leave?.sites.has(site) === true && leave.running === this.deps.turnRuns(actor.runId);
  }

  /** The same for the page a tab comes to rest on, which `arrived` waits for:
   *  while the User answered it may have gone to another site, asked about
   *  as well. Answers with the address the member was let at. */
  async requireArrivedPage(actor: AppMcpActor, arrived: () => Promise<string>, root: string, signal?: AbortSignal): Promise<string> {
    let url = await arrived();
    while (!this.mayUse(actor, url, root)) {
      await this.requirePage(actor, url, root, signal);
      url = await arrived();
    }
    return url;
  }

  /** A command of the project the member starts (a dev server): one card, one start. */
  async requireCommand(actor: AppMcpActor, command: string, reason: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.requireOffered();
    if (runsCommandsWithoutAsking(normalizeChatAgentMode(actor.agentMode), normalizeChatAgentPermissions(actor.runPermissions))) return;
    const answer = await this.ask(actor, { tool_name: "Bash", input: { command }, reason }, signal);
    signal?.throwIfAborted();
    if (!answer.allowed) throw new Error(`User did not let you start it. ${answer.reason}`.trim());
  }

  /** In Auto each card is answered for itself, as one of the CLI's own is (toolPermissions.ts). */
  private inChatLeaves(actor: AppMcpActor, url: string): boolean {
    return normalizeChatAgentMode(actor.agentMode) !== "auto" && this.chatLeaves.get(memberKey(actor))?.allows(url) === true;
  }

  private async askAboutSite(actor: AppMcpActor, site: string, url: string, signal?: AbortSignal): Promise<CardAnswer> {
    const key = `${turnKey(actor)}\n${site}`;
    for (let open = this.asking.get(key); open; open = this.asking.get(key)) {
      const answer = await abortable(open, signal);
      if (!answer.abandoned) return answer;
    }
    const card = this.ask(actor, { tool_name: BROWSER_PERMISSION_TOOL, input: { url: withoutSignIn(url) } }, signal).finally(() => this.asking.delete(key));
    this.asking.set(key, card);
    const answer = await card;
    signal?.throwIfAborted();
    return answer;
  }

  private async ask(actor: AppMcpActor, request: Parameters<AskUser>[1], signal?: AbortSignal): Promise<CardAnswer> {
    signal?.throwIfAborted();
    const { behavior, message } = await this.deps.askUser(actor, request, signal);
    // Turned off while the card was open.
    this.requireOffered();
    return { allowed: behavior === "allow", reason: typeof message === "string" ? message : "", abandoned: signal?.aborted === true };
  }
}

export function memberKey(actor: Pick<AppMcpActor, "conversationId" | "participantId">): string {
  return `${actor.conversationId}\n${actor.participantId}`;
}

/** A member's turn: what it was allowed or left undone in one is not taken up in the next. */
export function turnKey(actor: AppMcpActor): string {
  return `${memberKey(actor)}\n${actor.runId}`;
}
