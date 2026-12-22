import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeChatAgentMode, normalizeChatAgentPermissions, runsCommandsWithoutAsking } from "../../../shared/agentPermissions";
import { browserSite, isLocalHost, withoutSignIn } from "../../../shared/browser";
import { BROWSER_PERMISSION_TOOL } from "../../../shared/toolPermissionScope";
import type { AppMcpActor } from "../appMcp";
import { isPathInside } from "../repoFile";
import { abortable } from "./abortable";

/** A card the User answers: `behavior` "allow", or why not in `message`. */
export type AskUser = (actor: AppMcpActor, request: { tool_name: string; input: Record<string, unknown>; reason?: string }, signal?: AbortSignal) => Promise<Record<string, unknown>>;

export interface MemberAccessDependencies {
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

/** Which pages a member uses without a word, and which it asks the User
 *  about: the pages are hers, with her sign-ins. */
export class MemberAccess {
  /** The sites she allowed a member for the turn it is on. */
  private readonly turnSites = new Map<string, { runId: string | undefined; sites: ReadonlySet<string> }>();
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

  /** Whether the member may read and use the page as it is, without a card.
   *  Asked before each thing it does to one, so it answers at once. */
  mayUse(actor: AppMcpActor, url: string, root: string): boolean {
    if (url === "" || url === "about:blank") return true;
    const parsed = new URL(url);
    if (parsed.protocol === "file:") {
      return normalizeChatAgentMode(actor.agentMode) === "full-access" || isProjectFile(url, root);
    }
    const site = browserSite(url);
    return site !== undefined && (isLocalHost(parsed.hostname) || usesSitesWithoutAsking(actor)
      || this.deps.allowedSites().includes(site) || this.sitesOf(actor)?.has(site) === true || this.inChatLeaves(actor, url));
  }

  /** Lets the member at the page, after the User's leave where it needs it; throws without it. */
  async requirePage(actor: AppMcpActor, url: string, root: string, signal?: AbortSignal): Promise<void> {
    if (this.mayUse(actor, url, root)) return;
    const site = browserSite(url);
    if (!site) throw new Error("Only files of this chat's project can be opened in the browser.");
    const answer = await this.askAboutSite(actor, site, url, signal);
    if (!answer.allowed) throw new Error(`User did not let you use ${site} in the browser. ${answer.reason}`.trim());
    this.turnSites.set(memberKey(actor), { runId: actor.runId, sites: new Set([...this.sitesOf(actor) ?? [], site]) });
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
    if (runsCommandsWithoutAsking(normalizeChatAgentMode(actor.agentMode), normalizeChatAgentPermissions(actor.runPermissions))) return;
    const answer = await this.ask(actor, { tool_name: "Bash", input: { command }, reason }, signal);
    signal?.throwIfAborted();
    if (!answer.allowed) throw new Error(`User did not let you start it. ${answer.reason}`.trim());
  }

  private sitesOf(actor: AppMcpActor): ReadonlySet<string> | undefined {
    const known = this.turnSites.get(memberKey(actor));
    return known && known.runId === actor.runId ? known.sites : undefined;
  }

  /** In Auto each card is answered for itself, as one of the CLI's own is (toolPermissions.ts). */
  private inChatLeaves(actor: AppMcpActor, url: string): boolean {
    return normalizeChatAgentMode(actor.agentMode) !== "auto" && this.chatLeaves.get(memberKey(actor))?.allows(url) === true;
  }

  private async askAboutSite(actor: AppMcpActor, site: string, url: string, signal?: AbortSignal): Promise<CardAnswer> {
    const key = [memberKey(actor), actor.runId, site].join("\n");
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
    return { allowed: behavior === "allow", reason: typeof message === "string" ? message : "", abandoned: signal?.aborted === true };
  }
}

export function memberKey(actor: Pick<AppMcpActor, "conversationId" | "participantId">): string {
  return `${actor.conversationId}\n${actor.participantId}`;
}
