import type {
  ChatAppToolApproval, ChatConnectorSignInRequest, Conversation, RespondToChatAppToolApprovalRequest
} from "../../../../shared/types";
import { CliAgentRunner } from "../../cliAgents";
import { APP_CONNECTOR_SIGN_IN_TOOL } from "../../appMcp";
import {
  CONNECTOR_CONNECT_WAIT_MS, CONNECTOR_CONTROL_TIMEOUT_MS, CONNECTOR_PENDING_WAIT_MS, CONNECTOR_SIGN_IN_WAIT_MS, connectorSignInHost, connectorSignInSummary, isConnectorSignInRequest,
  matchMcpServer, parseConnectorSignInInput, parseMcpServerStatuses, sameMcpServerAddress, signInReturnAddress, signInReturnsToMemberComputer, type McpServerStatus
} from "../../../../shared/connectorSignIn";
import { deliverSignInReturn } from "./signInReturn";
import { addMcpServer, asSentence, connectsAtStart, serverNameTaken, type McpSignInStart, type NewServerOutcome } from "./newMcpServers";
import type { CodexMcpSignIn, MemberMcpServers } from "../../cliAgents/types";
import { chatAppToolApprovals, newAppToolApproval, reconnectConnectorForMember, upsertAppToolApproval } from "./approvalRecords";
import type { ToolPermissionDecision } from "./types";
import { chatParticipants } from "../members/identity";
import type { ChatAppMcpActor, ChatApprovalExecutionGuard } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

const CONNECTOR_SIGN_IN_ORPHANED = "No member is waiting for this sign-in any more; it ended before you answered.";
/** After Done, how long Codex is given to report the browser's return (it
 *  usually came back before the User pressed Done; a slow redirect, or Done
 *  pressed as the page was still finishing, gets this long). */
const CODEX_SIGN_IN_RESULT_WAIT_MS = 60_000;
const NOT_THIS_SIGN_IN_RETURN = "That is not the address this sign-in returned to. After signing in, copy the whole address of the page the browser opened (it starts with http://localhost or http://127.0.0.1) and paste it on the card.";

/** One CLI's way to sign the member's live process in to an MCP server. */
interface MemberMcpSignIn {
  /** The CLI, as messages to the member name it. */
  name: string;
  /** Whether a server that failed to connect gets a card to connect it again
   *  (Claude Code's `mcp_reconnect`); Codex has no such request. */
  reconnects: boolean;
  disabledMessage: string;
  /** Where the member finds a server's tools once connected. */
  findTools: string;
  /** What the member does instead when there is no live process to sign in. */
  noProcessHint: string;
  /** Its MCP servers; undefined when the member has no live process here. */
  servers(): Promise<McpServerStatus[] | undefined>;
  /** A server by its exact name the list leaves out (Codex lists only the
   *  servers its thread started, not one turned off). */
  lookup?(name: string): Promise<McpServerStatus | undefined>;
  /** Its CLI's servers, for adding one; undefined with no live process here. */
  settings(): MemberMcpServers | undefined;
  /** Starts a sign-in. No address: it signed in without the User. */
  authenticate(name: string): Promise<McpSignInStart>;
  /** The browser's return of the sign-in, pasted on a card shown away from
   *  the member's computer: handed to the CLI waiting for it here. */
  takeReturn(name: string, address: string): Promise<void>;
  /** After the User's Done (or a sign-in without the User): the server
   *  connected in the live process, or what came of it. `since`: when the
   *  sign-in the card shows was started. */
  finish(name: string, since: number): Promise<Record<string, unknown>>;
}

/** The call a card is raised for. */
interface CardCaller {
  actor: ChatAppMcpActor;
  conversation: Conversation;
  requesterId: string;
  reason?: string;
  /** Aborts when the member's CLI gives up on this call. */
  abandoned?: AbortSignal;
}

/** A card the User agreed to. */
interface AnsweredCard {
  approval: ChatAppToolApproval;
}

/** `startedAt`: before its sign-in was started. */
type AddedServer = Extract<NewServerOutcome, { added: true }> & { card: ChatAppToolApproval; startedAt: number };

function isAnsweredCard(asked: AnsweredCard | Record<string, unknown>): asked is AnsweredCard {
  return "approval" in asked;
}

function isAddedServer(added: AddedServer | Record<string, unknown>): added is AddedServer {
  return added.added === true;
}

async function startSignIn(cli: MemberMcpSignIn, name: string): Promise<McpSignInStart> {
  const auth = await cli.authenticate(name);
  if (auth.authUrl && !connectorSignInHost(auth.authUrl)) throw new Error("it returned a sign-in address the app does not open.");
  return auth;
}

/** Sign-in cards for connectors a member's CLI needs. */
export class ConnectorSignIns {
  /** Sign-in cards members' calls wait on in this process, by how many calls
   *  wait. Any other pending one was left by a call that ended (the app
   *  restarted), and is closed rather than answered into nothing. */
  private readonly connectorSignInWaiters = new Map<string, number>();
  /** Sign-in cards answered Done whose server is being reconnected. */
  private readonly connectorSignInReconnects = new Map<string, Promise<Record<string, unknown>>>();
  /** Cards of new servers answered Connect whose server is being added. */
  private readonly serverAdds = new Map<string, Promise<AddedServer | Record<string, unknown>>>();
  /** When the sign-in a card shows was started (Codex reports how it went,
   *  and only one started since then counts). */
  private readonly connectorSignInStarts = new Map<string, number>();
  /** Done with the address the browser was sent back to (a card answered
   *  away from the member's computer), until the waiting call hands it over. */
  private readonly connectorSignInReturns = new Map<string, string>();
  private connectorSignedInObserver?: () => void;

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "host" | "runOwners" | "store" | "toolPermissions">,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "storage">
  ) {}

  /** Told when a member's connector was connected through the sign-in card
   *  (the computer's usage signals; a machine's runtime sets none). */
  setConnectorSignedInObserver(observer: (() => void) | undefined): void {
    this.connectorSignedInObserver = observer;
  }

  /** A member asks the User to sign in to (or reconnect) an MCP server its
   *  task needs, or to connect a new one by its address
   *  (src/shared/connectorSignIn.ts). The call waits for the User as a
   *  permission card does. The sign-in address comes from the member's own
   *  CLI, and after "Done" the server is connected in the member's live
   *  process, so its tools are there for the rest of the same reply. The card
   *  stays open (its server card too) until what came of it is recorded. */
  async requestConnectorSignInFromTool(actor: ChatAppMcpActor, rawRequest: unknown, abandoned?: AbortSignal): Promise<Record<string, unknown>> {
    let input: { connector: string; url?: string; reason?: string };
    try {
      input = parseConnectorSignInInput(rawRequest);
    } catch (error) {
      return { status: "error", message: (error instanceof Error ? error.message : String(error)) };
    }
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      return { status: "error", message: "The requesting member is no longer in this chat." };
    }
    // The member's turn stopping, or its CLI giving up on this call. The CLI's
    // requests end only with the turn: several calls may wait for one of them.
    const runSignal = actor.runId ? this.chat.activeRuns.firstChatRunController(actor.runId)?.signal : undefined;
    const signals = [runSignal, abandoned].filter((item): item is AbortSignal => Boolean(item));
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const cli = requester.kind === "claude-code"
      ? this.claudeSignIn(actor.conversationId, actor.participantId, runSignal)
      : requester.kind === "codex-cli"
        ? this.codexSignIn(actor.conversationId, actor.participantId, runSignal)
        : undefined;
    if (!cli) {
      return {
        status: "unsupported",
        message: "Signing in from the chat works for Claude Code and Codex members only. Tell the User which server needs signing in; they sign in through your CLI's own MCP settings."
      };
    }
    const caller: CardCaller = { actor, conversation, requesterId: requester.id, reason: input.reason, abandoned };
    try {
      const servers = await cli.servers();
      if (!servers) {
        return { status: "unavailable", message: `This member has no live ${cli.name} process on this device to sign in from.${cli.noProcessHint}` };
      }
      if (!input.url) {
        const found = await this.findServer(cli, servers, input.connector);
        return "name" in found ? await this.connectServer(caller, cli, found, signal) : found.result;
      }
      // A new server's name or address the CLI knows already: that server.
      const known = servers.find((item) => item.name.toLowerCase() === input.connector.toLowerCase()) ?? await cli.lookup?.(input.connector) ??
        servers.find((item) => sameMcpServerAddress(item.url, input.url!));
      if (known) {
        const address = known.url ?? (await cli.settings()?.saved(known.name))?.url;
        return sameMcpServerAddress(address, input.url) ? await this.connectServer(caller, cli, known, signal) : serverNameTaken(cli.name, known.name);
      }
      const added = await this.addNewServer(caller, cli, input.connector, input.url, runSignal);
      if (!isAddedServer(added)) return added;
      const result = await this.connectServer(caller, cli, added.server, signal, added);
      // As after `codex mcp add`: a new server not signed in to stays, and waits.
      return result.status === "connected" ? result : {
        ...result,
        message: `${asSentence(String(result.message))} ${added.server.name} stays added and waits for its sign-in; call again with its name when it is needed.`
      };
    } catch (error) {
      return { status: "error", connector: input.connector, message: `${cli.name}: ${(error instanceof Error ? error.message : String(error))}` };
    }
  }

  /** Gets a server its CLI has connected, with a card for what only the User
   *  can do. `added`: it was new, and its sign-in is started already. */
  private async connectServer(caller: CardCaller, cli: MemberMcpSignIn, from: McpServerStatus, signal?: AbortSignal, added?: AddedServer): Promise<Record<string, unknown>> {
    const { actor, conversation } = caller;
    const startedAt = added?.startedAt ?? Date.now();
    let server = from;
    let auth: McpSignInStart = added?.auth ?? {};
    let joined: ChatAppToolApproval | undefined;
    try {
      // Still connecting: given a moment, as the CLI's own list would show it settle.
      const pendingUntil = Date.now() + (cli.reconnects ? CONNECTOR_CONNECT_WAIT_MS : CONNECTOR_PENDING_WAIT_MS);
      while (server.status === "pending" && Date.now() < pendingUntil && !signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        server = (await cli.servers())?.find((item) => item.name === server.name) ?? server;
      }
      if (server.status === "connected") {
        return { status: "connected", connector: server.name, message: `${added ? "Added and connected" : "Already connected"}; its tools are available${cli.findTools}.` };
      }
      if (server.status === "disabled") {
        return { status: "disabled", connector: server.name, message: cli.disabledMessage };
      }
      if (server.status === "pending" && !cli.reconnects) {
        return { status: "pending", connector: server.name, message: `${cli.name} is still starting ${server.name}. Call again in a moment.` };
      }
      if (server.status !== "needs-auth" && !cli.reconnects) {
        return {
          status: server.status,
          connector: server.name,
          message: `${cli.name} reports ${server.status} for ${server.name}, and signing in does not fix that. Tell the User what failed.`
        };
      }
      // Asked again while its card waits: the same card. Signing in again
      // would start a new sign-in and spoil the one the User may be in.
      joined = this.waitedCard((await this.deps.storage.getConversation(conversation.id)) ?? conversation, caller.requesterId, server.name, "sign-in");
      if (!joined && server.status === "needs-auth") {
        if (!added) auth = await startSignIn(cli, server.name);
        if (!auth.authUrl) {
          // Signed in without the User (a saved session was renewed).
          return await cli.finish(server.name, startedAt);
        }
      }
    } catch (error) {
      return { status: "error", connector: server.name, message: `${cli.name}: ${(error instanceof Error ? error.message : String(error))}` };
    }

    const authUrl = auth.authUrl;
    const request: ChatConnectorSignInRequest = {
      kind: "connectorSignIn",
      connector: server.name,
      action: server.status === "needs-auth" ? "sign-in" : "reconnect",
      ...(authUrl ? { authUrl } : {}),
      // The CLI takes the browser's return itself, on its own computer.
      ...(authUrl && auth.callbackOnMemberComputer === true ? { callbackOnMemberComputer: true } : {}),
      ...(added ? { afterApprovalId: added.card.id } : {}),
      ...(caller.reason ? { reason: caller.reason } : {})
    };
    const asked = await this.askOnCard(caller, request, joined, startedAt);
    if (!isAnsweredCard(asked)) return asked;
    const { approval } = asked;
    // Every call that waited on the card gets the same result: one reconnect.
    let reconnect = this.connectorSignInReconnects.get(approval.id);
    if (!reconnect) {
      const signInReturn = this.connectorSignInReturns.get(approval.id);
      this.connectorSignInReturns.delete(approval.id);
      reconnect = (async () => {
        let returned: Record<string, unknown> | undefined;
        if (signInReturn) {
          try {
            await cli.takeReturn(request.connector, signInReturn);
          } catch (error) {
            returned = { status: "error", connector: request.connector,
              message: `${cli.name} could not finish signing in to ${request.connector}: ${(error instanceof Error ? error.message : String(error))}` };
          }
        }
        const result = returned ?? await cli.finish(request.connector, this.connectorSignInStarts.get(approval.id) ?? startedAt);
        if (result.status === "connected") {
          try {
            this.connectorSignedInObserver?.();
          } catch {
            // An observer never changes the sign-in.
          }
        }
        await this.recordConnectorSignInResult(actor.conversationId, approval.id, result);
        return result;
      })().finally(() => {
        this.connectorSignInReconnects.delete(approval.id);
        this.connectorSignInStarts.delete(approval.id);
      });
      this.connectorSignInReconnects.set(approval.id, reconnect);
    }
    return reconnect;
  }

  /** The server the member named among those its CLI has. */
  private async findServer(cli: MemberMcpSignIn, servers: McpServerStatus[], name: string): Promise<McpServerStatus | { result: Record<string, unknown> }> {
    const match = matchMcpServer(servers, name);
    if (match.kind === "match") return match.server;
    if (match.kind === "ambiguous") {
      return { result: { status: "ambiguous", message: `Several MCP servers match "${name}"; call again with one of these names.`, names: match.names } };
    }
    return await cli.lookup?.(name) ?? { result: {
      status: "not_found",
      message: `${cli.name} has no MCP server named "${name}". To connect a new one, call again with its url.`,
      ...(match.suggestions.length > 0 ? { similar: match.suggestions } : {})
    } };
  }

  /** A server the CLI does not have: its card first, always, whatever the
   *  member's access mode (its name and address come from the model), and
   *  only after the User's Connect is anything written. */
  private async addNewServer(caller: CardCaller, cli: MemberMcpSignIn, name: string, url: string, runSignal?: AbortSignal): Promise<AddedServer | Record<string, unknown>> {
    const settings = cli.settings();
    if (!settings) throw new Error("this member's process ended.");
    const saved = await settings.saved(name);
    if (saved && !sameMcpServerAddress(saved.url, url)) return serverNameTaken(cli.name, name);
    if (saved?.onlyAtStart) return connectsAtStart(cli.name, name);
    const asked = await this.askOnCard(caller, { kind: "connectorSignIn", connector: name, action: "add", serverUrl: url, cli: cli.name, ...(caller.reason ? { reason: caller.reason } : {}) });
    if (!isAnsweredCard(asked)) return asked;
    const { approval } = asked;
    // Every call that waited on the card gets the same result: added once, at
    // the address the User saw, until the turn stops (not one call of it).
    let adding = this.serverAdds.get(approval.id);
    if (!adding) {
      const startedAt = Date.now();
      const address = (approval.request as ChatConnectorSignInRequest).serverUrl ?? url;
      adding = addMcpServer(cli.name, settings, (server) => startSignIn(cli, server), name, address, runSignal).then(async (outcome) => {
        await this.recordConnectorSignInResult(caller.conversation.id, approval.id, outcome.added ? { status: "connected" } : outcome.result);
        return outcome.added ? { ...outcome, card: approval, startedAt } : outcome.result;
      }).finally(() => this.serverAdds.delete(approval.id));
      this.serverAdds.set(approval.id, adding);
    }
    return adding;
  }

  /** The card for this server a call of this member waits on already. */
  private waitedCard(chat: Conversation, requesterId: string, connector: string, action: "add" | "sign-in"): ChatAppToolApproval | undefined {
    return chatAppToolApprovals(chat).find((item) =>
      item.status === "pending" && item.toolName === APP_CONNECTOR_SIGN_IN_TOOL && item.requesterParticipantId === requesterId &&
      isConnectorSignInRequest(item.request) && item.request.connector === connector && (item.request.action === "add") === (action === "add") &&
      (this.connectorSignInWaiters.get(item.id) ?? 0) > 0);
  }

  /** Puts the request on a card (or waits on `joined`, the same one another
   *  call raised) until the User answers it: the card when she agreed, else
   *  what the member is told. */
  private async askOnCard(caller: CardCaller, request: ChatConnectorSignInRequest, joined?: ChatAppToolApproval, startedAt = Date.now()): Promise<AnsweredCard | Record<string, unknown>> {
    const { actor, conversation, abandoned } = caller;
    const { authUrl } = request;
    let approval: ChatAppToolApproval | undefined;
    this.connectorSignInWaiterAdd(joined?.id ?? "");
    let waitingOn = joined?.id ?? "";
    try {
      approval = joined ?? await this.chat.store.withChatMutation(conversation, async () => {
        const current = chatParticipants(conversation).find((participant) => participant.id === caller.requesterId);
        if (!current) {
          throw new Error("The requesting member is no longer in this chat.");
        }
        const now = new Date().toISOString();
        const raced = this.waitedCard(conversation, current.id, request.connector, request.action === "add" ? "add" : "sign-in");
        // A new server's card stands for the address it shows, and no other.
        if (raced && (raced.request as ChatConnectorSignInRequest).serverUrl !== request.serverUrl) return undefined;
        // Raised by another call meanwhile: that card, with this sign-in's
        // address, since the CLI's newest sign-in is the one that works.
        const next: ChatAppToolApproval = raced
          ? { ...raced, ...(authUrl ? { request: { ...(raced.request as ChatConnectorSignInRequest), ...request } } : {}), updatedAt: now }
          : newAppToolApproval(conversation, current, APP_CONNECTOR_SIGN_IN_TOOL, "permissions.request", request, connectorSignInSummary(current.handle, request), "pending");
        if (!raced) {
          // A card for this server no call here waits on is left from a call
          // that ended: closed, so only this one is open.
          for (const stale of chatAppToolApprovals(conversation)) {
            if (stale.status === "pending" && stale.toolName === APP_CONNECTOR_SIGN_IN_TOOL && stale.requesterParticipantId === current.id &&
              isConnectorSignInRequest(stale.request) && stale.request.connector === request.connector && !this.connectorSignInWaiters.has(stale.id)) {
              upsertAppToolApproval(conversation, { ...stale, status: "expired", error: CONNECTOR_SIGN_IN_ORPHANED, updatedAt: now });
              this.connectorSignInStarts.delete(stale.id);
            }
          }
          if (actor.runId && actor.triggerMessageId) {
            next.resumeContext = {
              runId: actor.runId,
              triggerMessageId: actor.triggerMessageId,
              participantRequestBatchId: actor.participantRequestBatchId
            };
          }
        }
        upsertAppToolApproval(conversation, next);
        conversation.updatedAt = now;
        if (authUrl && !this.connectorSignInStarts.has(next.id)) this.connectorSignInStarts.set(next.id, startedAt);
        // Waited on from before its save, so nothing takes it for a card left
        // by a call that ended.
        this.connectorSignInWaiterAdd(next.id);
        waitingOn = next.id;
        await this.chat.store.saveConversation(conversation);
        return next;
      });
    } catch (error) {
      this.connectorSignInWaiterRelease(waitingOn);
      return { status: "error", connector: request.connector, message: (error instanceof Error ? error.message : String(error)) };
    }
    if (!approval) {
      return { status: "waiting", connector: request.connector, message: `The User is still looking at a card to connect ${request.connector} at another address. Wait for their answer.` };
    }
    void this.deps.debugLogs.write("chat.connector-sign-in.asked", {
      conversationId: actor.conversationId,
      participantId: actor.participantId,
      runId: actor.runId,
      approvalId: approval.id,
      action: request.action,
      joined: Boolean(joined),
      authHost: connectorSignInHost(authUrl)
    });

    let decision: ToolPermissionDecision;
    try {
      decision = await this.chat.toolPermissions.waitForToolPermissionDecision(actor.conversationId, approval.id, actor.runId, abandoned);
    } finally {
      this.connectorSignInWaiterRelease(approval.id);
    }
    if (decision.approve) return { approval };
    const latest = await this.deps.storage.getConversation(actor.conversationId);
    const stored = latest ? chatAppToolApprovals(latest).find((item) => item.id === approval.id) : undefined;
    this.connectorSignInReturns.delete(approval.id);
    if (decision.source === "user" && stored?.status === "denied") {
      this.connectorSignInStarts.delete(approval.id);
      return {
        status: "declined",
        connector: request.connector,
        message: request.action === "add"
          ? "The User chose not to connect it. Nothing was added. Go on without it, or tell them what you need it for."
          : "The User chose not to sign in now. Go on without it, or tell them what you need it for."
      };
    }
    // Another call still waits on the same card: it stays open for that one.
    if ((this.connectorSignInWaiters.get(approval.id) ?? 0) === 0) {
      this.connectorSignInStarts.delete(approval.id);
      await this.closePendingConnectorSignIn(actor.conversationId, approval.id, decision.reason ?? "The sign-in card was not answered.");
    }
    return {
      status: "expired",
      connector: request.connector,
      message: request.action === "add" ? "The card closed without the User's answer. Nothing was added." : "The sign-in card closed without the User's answer."
    };
  }

  private connectorSignInWaiterAdd(approvalId: string): void {
    if (approvalId) this.connectorSignInWaiters.set(approvalId, (this.connectorSignInWaiters.get(approvalId) ?? 0) + 1);
  }

  private connectorSignInWaiterRelease(approvalId: string): void {
    const count = (this.connectorSignInWaiters.get(approvalId) ?? 0) - 1;
    if (count > 0) this.connectorSignInWaiters.set(approvalId, count);
    else this.connectorSignInWaiters.delete(approvalId);
  }

  /** Claude Code: its control requests to the member's live process. */
  private claudeSignIn(conversationId: string, participantId: string, signal?: AbortSignal): MemberMcpSignIn {
    const runner = this.deps.cliRunner as Partial<Pick<CliAgentRunner, "memberClaudeControl" | "memberClaudeMcp">>;
    const control = (request: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => runner.memberClaudeControl
      ? runner.memberClaudeControl.call(this.deps.cliRunner, conversationId, participantId, request, CONNECTOR_CONTROL_TIMEOUT_MS, signal)
      : Promise.resolve(undefined);
    const serverNow = async (name: string): Promise<McpServerStatus | undefined> =>
      parseMcpServerStatuses(await control({ subtype: "mcp_status" })).find((server) => server.name === name);
    return {
      name: "Claude Code",
      reconnects: true,
      disabledMessage: "The User turned this server off in Claude Code (/mcp). Ask them to turn it on if you need it.",
      findTools: " (find them with ToolSearch)",
      noProcessHint: "",
      servers: async () => {
        const status = await control({ subtype: "mcp_status" });
        return status ? parseMcpServerStatuses(status) : undefined;
      },
      settings: () => runner.memberClaudeMcp?.call(this.deps.cliRunner, conversationId, participantId),
      authenticate: async (name) => {
        const auth = await control({ subtype: "mcp_authenticate", serverName: name }) ?? {};
        const authUrl = typeof auth.authUrl === "string" ? auth.authUrl : undefined;
        // No address, or none the User must open: a saved session was renewed.
        if (!authUrl || auth.requiresUserAction === false) return {};
        return { authUrl, ...(auth.callbackExpected === true ? { callbackOnMemberComputer: true } : {}) };
      },
      // Claude Code's own request for a return no browser could bring (it
      // checks the sign-in's state itself).
      takeReturn: async (name, address) => {
        const taken = await control({ subtype: "mcp_oauth_callback_url", serverName: name, callbackUrl: address });
        if (!taken) throw new Error("this member's Claude Code process ended.");
      },
      finish: (name) => reconnectConnectorForMember(control, serverNow, name)
    };
  }

  /** Codex: the member's live app-server (`mcpServer/oauth/login`). Codex
   *  starts the server again in the thread by itself once the browser came
   *  back, so Done only waits for that. */
  private codexSignIn(conversationId: string, participantId: string, signal?: AbortSignal): MemberMcpSignIn {
    const runner = this.deps.cliRunner as Partial<Pick<CliAgentRunner, "memberCodexMcp">>;
    const live = (): CodexMcpSignIn | undefined => runner.memberCodexMcp?.call(this.deps.cliRunner, conversationId, participantId);
    const serverNow = async (name: string): Promise<McpServerStatus | undefined> => live()?.server(name);
    // The process the sign-in was started in: it is the one Codex tells how
    // the browser's return went, also if the member's process was replaced
    // before Done (a call that joined the card has none, and asks the live one).
    let signedInWith: CodexMcpSignIn | undefined;
    return {
      name: "Codex",
      reconnects: false,
      disabledMessage: "The User turned this server off in Codex (`enabled = false` in its config). Ask them to turn it on if you need it.",
      findTools: "",
      noProcessHint: " Tell the User to run `codex mcp login <name>` in a terminal, then ask you again.",
      servers: async () => live()?.servers(),
      settings: live,
      lookup: async (name) => live()?.server(name),
      authenticate: async (name) => {
        const codex = live();
        if (!codex) throw new Error("this member's Codex process ended.");
        const { authUrl } = await codex.login(name, Math.round(CONNECTOR_SIGN_IN_WAIT_MS / 1000));
        signedInWith = codex;
        return { authUrl, ...(signInReturnsToMemberComputer(authUrl) ? { callbackOnMemberComputer: true } : {}) };
      },
      // Codex's listener on this computer takes it as from the browser.
      takeReturn: (_name, address) => deliverSignInReturn(address, signal),
      finish: async (name, since) => {
        try {
          const codex = signedInWith ?? live();
          if (!codex) {
            return { status: "unavailable", connector: name, message: "This member's Codex process ended before the sign-in came back." };
          }
          const result = await codex.loginResult(name, since, CODEX_SIGN_IN_RESULT_WAIT_MS, signal);
          if (!result && signal?.aborted) {
            return { status: "cancelled", connector: name, message: "The member's turn stopped before Codex confirmed the sign-in." };
          }
          if (result && !result.success) {
            return { status: "error", connector: name, message: `Codex could not sign in to ${name}: ${result.error ?? "the sign-in failed"}.` };
          }
          let server = await serverNow(name);
          // Signed in: Codex is starting the server again in this session,
          // and may still report its state from before the sign-in.
          const startingUntil = Date.now() + CONNECTOR_PENDING_WAIT_MS;
          while (result && server?.status !== "connected" && Date.now() < startingUntil && !signal?.aborted) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            server = await serverNow(name);
          }
          if (server?.status === "connected") {
            return { status: "connected", connector: name, message: "Connected. Its tools are available now, in this same reply." };
          }
          return {
            status: server?.status ?? "not_found",
            connector: name,
            message: result
              ? `Codex signed in to ${name}, but still reports ${server?.status ?? "no such server"} for it.`
              : `The User finished, but no sign-in to ${name} came back to Codex; it still reports ${server?.status ?? "no such server"}.`
          };
        } catch (error) {
          return { status: "error", connector: name, message: `Codex: ${(error instanceof Error ? error.message : String(error))}` };
        }
      }
    };
  }

  /** What came of the User's "Done", on its card: the card (and its server
   *  card, which waits for this) closes with it. */
  private async recordConnectorSignInResult(conversationId: string, approvalId: string, result: Record<string, unknown>): Promise<void> {
    const conversation = await this.deps.storage.getConversation(conversationId);
    if (!conversation || conversation.kind !== "chat") return;
    await this.chat.store.saveChatChange(conversation, () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
      if (!approval) return;
      const now = new Date().toISOString();
      const { error: _previous, ...rest } = approval;
      upsertAppToolApproval(conversation, {
        ...rest,
        consumedAt: now,
        updatedAt: now,
        ...(result.status === "connected" ? {} : { error: typeof result.message === "string" ? result.message : "It is still not connected." })
      });
    }).catch((error) => {
      void this.deps.debugLogs.write("chat.connector-sign-in.record-error", { conversationId, approvalId, message: (error instanceof Error ? error.message : String(error)) });
    });
  }

  /** A sign-in card nobody answered (the member's turn stopped, or the wait ran out). */
  private async closePendingConnectorSignIn(conversationId: string, approvalId: string, reason: string): Promise<void> {
    const conversation = await this.deps.storage.getConversation(conversationId);
    if (!conversation || conversation.kind !== "chat") return;
    await this.chat.store.saveChatChange(conversation, () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
      if (!approval || approval.status !== "pending") return;
      upsertAppToolApproval(conversation, {
        ...approval,
        status: /stop|cancel/i.test(reason) ? "cancelled" : "expired",
        error: reason,
        updatedAt: new Date().toISOString()
      });
    }).catch(() => undefined);
  }

  /** The User's answer to a sign-in card: Done (approve) or Not now. The
   *  member's waiting call does the rest. A card no call waits on any more
   *  is closed instead, saying so. */
  async respondToConnectorSignInApproval(
    request: RespondToChatAppToolApprovalRequest,
    execution?: ChatApprovalExecutionGuard
  ): Promise<Conversation | undefined> {
    const conversation = await this.deps.storage.getConversation(request.conversationId);
    if (!conversation || conversation.kind !== "chat") {
      return conversation;
    }
    let decided: ChatAppToolApproval | undefined;
    await this.chat.store.withChatMutation(conversation, async () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === request.approvalId);
      if (!approval || approval.toolName !== APP_CONNECTOR_SIGN_IN_TOOL) {
        throw new Error("App tool approval request was not found.");
      }
      if (approval.status !== "pending") {
        throw new Error("App tool approval request has already been answered.");
      }
      // Done from a card away from the member's computer: the address the
      // browser was sent back to, which must be this sign-in's own return.
      let signInReturn: string | undefined;
      if (request.approve && request.signInCallbackUrl !== undefined) {
        const asked = isConnectorSignInRequest(approval.request) ? approval.request : undefined;
        signInReturn = signInReturnAddress(asked?.authUrl, request.signInCallbackUrl);
        if (!signInReturn) throw new Error(NOT_THIS_SIGN_IN_RETURN);
      }
      await execution?.beforeApply(approval);
      const now = new Date().toISOString();
      decided = (this.connectorSignInWaiters.get(approval.id) ?? 0) > 0
        ? { ...approval, status: request.approve ? "approved" : "denied", updatedAt: now }
        : { ...approval, status: "expired", error: CONNECTOR_SIGN_IN_ORPHANED, updatedAt: now };
      upsertAppToolApproval(conversation, decided);
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
      if (signInReturn && decided.status === "approved") this.connectorSignInReturns.set(approval.id, signInReturn);
    });
    if (!decided) {
      throw new Error("App tool approval request could not be resolved.");
    }
    this.chat.toolPermissions.resolveToolPermissionApproval(request.approvalId, request.approve
      ? { approve: true, source: "user" }
      : { approve: false, source: "user", reason: "The User chose not to sign in now." });
    return conversation;
  }

  /** Sign-in cards of this device's members left by calls that ended: open
   *  ones no call waits on, and Done ones whose reconnect never finished (the
   *  app quit meanwhile). Both are closed, saying so, rather than shown as
   *  waiting forever. */
  expireOrphanedConnectorSignIns(conversation: Conversation): boolean {
    const owned = new Set(chatParticipants(conversation).filter((participant) => this.chat.host.ownsParticipant(participant)).map((participant) => participant.id));
    const now = new Date().toISOString();
    let changed = false;
    const nextApprovals = chatAppToolApprovals(conversation).map((approval) => {
      if (this.chat.runOwners.cardOwnedElsewhere(conversation, approval)) return approval;
      if (approval.toolName !== APP_CONNECTOR_SIGN_IN_TOOL || !owned.has(approval.requesterParticipantId) ||
        (approval.homeMachineId && approval.homeMachineId !== this.chat.host.hostMachineId)) {
        return approval;
      }
      if (approval.status === "pending" && !this.connectorSignInWaiters.has(approval.id)) {
        changed = true;
        this.connectorSignInStarts.delete(approval.id);
        return { ...approval, status: "expired" as const, error: CONNECTOR_SIGN_IN_ORPHANED, updatedAt: now };
      }
      if (approval.status === "approved" && !approval.consumedAt && !this.connectorSignInReconnects.has(approval.id) && !this.serverAdds.has(approval.id)) {
        changed = true;
        // A new server may be in the CLI's settings by then: asked again, the member finds it there.
        const adding = isConnectorSignInRequest(approval.request) && approval.request.action === "add" ? approval.request : undefined;
        const closed = adding
          ? `The app closed while it was connecting the server, so ${adding.cli ?? "the CLI"} may have it in its settings already.`
          : "The app closed before it could connect the server.";
        return { ...approval, consumedAt: now, error: `${closed} Ask the member again if it is still needed.`, updatedAt: now };
      }
      return approval;
    });
    if (changed) {
      conversation.metadata = { ...conversation.metadata, pendingAppToolApprovals: nextApprovals };
    }
    return changed;
  }
}
