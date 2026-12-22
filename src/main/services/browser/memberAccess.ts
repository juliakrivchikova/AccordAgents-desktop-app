import { realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import { browserSite, isLocalHost } from "../../../shared/browser";
import { BROWSER_PERMISSION_TOOL } from "../../../shared/toolPermissionScope";
import type { AppMcpActor } from "../appMcp";
import { isPathInside } from "../repoFile";

/** A card the User answers: `behavior` "allow", or why not in `message`. */
export type AskUser = (actor: AppMcpActor, request: { tool_name: string; input: Record<string, unknown> }, signal?: AbortSignal) => Promise<Record<string, unknown>>;

export interface MemberAccessDependencies {
  /** Sites every member opens without asking (Settings → General). */
  allowedSites(): readonly string[];
  askUser: AskUser;
}

interface CardAnswer {
  allowed: boolean;
  reason: string;
  /** Its call ended before the User answered: another call may ask again. */
  abandoned: boolean;
}

/** A mode that asks nothing, for what the member's rights let it do at all. */
function runsUnasked(actor: AppMcpActor, right: (rights: ReturnType<typeof normalizeChatAgentPermissions>) => boolean): boolean {
  const mode = normalizeChatAgentMode(actor.agentMode);
  return (mode === "auto" || mode === "full-access") && right(normalizeChatAgentPermissions(actor.runPermissions));
}

async function isProjectFile(url: string, root: string): Promise<boolean> {
  try {
    const [file, project] = await Promise.all([realpath(fileURLToPath(url)), realpath(root)]);
    return isPathInside(project, file);
  } catch {
    return false;
  }
}

/** Which pages a member uses without a word, and which it asks the User
 *  about: the pages are hers, with her sign-ins. */
export class MemberAccess {
  /** The sites she allowed a member for the turn it is on. */
  private readonly turnSites = new Map<string, { runId: string | undefined; sites: Set<string> }>();
  /** Cards open now, so calls made at once share one. */
  private readonly asking = new Map<string, Promise<CardAnswer>>();

  constructor(private readonly deps: MemberAccessDependencies) {}

  /** Whether the member may read and use the page as it is, without a card. */
  async mayUse(actor: AppMcpActor, url: string, root: string): Promise<boolean> {
    if (url === "" || url === "about:blank") return true;
    const parsed = new URL(url);
    if (parsed.protocol === "file:") {
      return normalizeChatAgentMode(actor.agentMode) === "full-access" || isProjectFile(url, root);
    }
    const site = browserSite(url);
    return site !== undefined && (isLocalHost(parsed.hostname) || runsUnasked(actor, (rights) => rights.webAccess)
      || this.deps.allowedSites().includes(site) || this.sitesOf(actor).has(site));
  }

  /** Lets the member at the page, after the User's leave where it needs it; throws without it. */
  async requirePage(actor: AppMcpActor, url: string, root: string, signal?: AbortSignal): Promise<void> {
    if (await this.mayUse(actor, url, root)) return;
    const site = browserSite(url);
    if (!site) throw new Error("Only files of this chat's project can be opened in the browser.");
    const answer = await this.ask(actor, site, { tool_name: BROWSER_PERMISSION_TOOL, input: { url } }, signal);
    if (!answer.allowed) throw new Error(`User did not let you use ${site} in the browser. ${answer.reason}`.trim());
    this.sitesOf(actor).add(site);
  }

  /** The same for the page a tab comes to rest on, which `arrived` waits for:
   *  while the User answered it may have gone to another site, asked about
   *  as well. Answers with the address the member was let at. */
  async requireArrivedPage(actor: AppMcpActor, arrived: () => Promise<string>, root: string, signal?: AbortSignal): Promise<string> {
    let url = await arrived();
    while (!await this.mayUse(actor, url, root)) {
      await this.requirePage(actor, url, root, signal);
      url = await arrived();
    }
    return url;
  }

  /** A command of the project the member starts (a dev server). */
  async requireCommand(actor: AppMcpActor, command: string, signal?: AbortSignal): Promise<void> {
    if (runsUnasked(actor, (rights) => rights.shell.enabled)) return;
    const answer = await this.ask(actor, command, { tool_name: "Bash", input: { command } }, signal);
    if (!answer.allowed) throw new Error(`User did not let you start it. ${answer.reason}`.trim());
  }

  private sitesOf(actor: AppMcpActor): Set<string> {
    const key = memberKey(actor);
    const known = this.turnSites.get(key);
    if (known && known.runId === actor.runId) return known.sites;
    const sites = new Set<string>();
    this.turnSites.set(key, { runId: actor.runId, sites });
    return sites;
  }

  private async ask(actor: AppMcpActor, subject: string, request: Parameters<AskUser>[1], signal?: AbortSignal): Promise<CardAnswer> {
    const key = [memberKey(actor), actor.runId, subject].join("\n");
    for (let open = this.asking.get(key); open; open = this.asking.get(key)) {
      const answer = await open;
      if (!answer.abandoned) return answer;
      signal?.throwIfAborted();
    }
    const card = this.deps.askUser(actor, request, signal)
      .then(({ behavior, message }) => ({ allowed: behavior === "allow", reason: typeof message === "string" ? message : "", abandoned: signal?.aborted === true }))
      .finally(() => this.asking.delete(key));
    this.asking.set(key, card);
    return card;
  }
}

export function memberKey(actor: Pick<AppMcpActor, "conversationId" | "participantId">): string {
  return `${actor.conversationId}\n${actor.participantId}`;
}
