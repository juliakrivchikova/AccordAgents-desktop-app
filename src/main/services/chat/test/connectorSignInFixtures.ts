import { setTimeout as delay } from "node:timers/promises";
import type { ChatAppToolApproval, ChatParticipant, ChatRoleConfig, Conversation } from "../../../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../../../shared/chatPromptContext";
import type { McpServerStatus } from "../../../../shared/connectorSignIn";
import type { CodexMcpSignIn, MemberMcpServers, SavedMcpServer } from "../../cliAgents/types";
import { ChatService } from "../../chat";

export const NOW = "2026-01-01T00:00:00.000Z";
export const ROLE: ChatRoleConfig = { id: "engineer", label: "Engineer", instructions: "Answer directly.", version: 1, updatedAt: NOW };
export const AUTH_URL = "https://claude.ai/api/organizations/org/mcp/start-auth/sentry?state=abc";
export const CODEX_AUTH_URL = "https://mcp.notion.com/authorize?response_type=code&client_id=c1&redirect_uri=http%3A%2F%2F127.0.0.1%3A53123%2Fcallback&state=s1";

export const CHAT_ID = "chat-connector";

export function actor(patch: Record<string, unknown> = {}): any {
  return {
    conversationId: CHAT_ID, participantId: "claude-admin", roleConfigId: ROLE.id, roleConfigVersion: 1,
    capabilities: ["permissions.request"], triggerMessageId: "m1", ...patch
  };
}

export function approvals(storage: any): ChatAppToolApproval[] {
  return (storage.current.metadata.pendingAppToolApprovals ?? []) as ChatAppToolApproval[];
}

export async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await delay(5);
  }
  throw new Error("timed out waiting");
}

export async function waitForCard(storage: any): Promise<ChatAppToolApproval> {
  await waitFor(() => approvals(storage).some((approval) => approval.status === "pending"));
  return approvals(storage).find((approval) => approval.status === "pending")!;
}

/** The MCP servers of a member's CLI: what its settings hold, and what the
 *  live process says of a server connected by its address. */
function fakeMcpSettings(servers: Record<string, string>) {
  const settings = {
    saved: {} as Record<string, SavedMcpServer>,
    /** Taking a server back fails: the CLI's process ended. */
    gone: false,
    /** How a new server answers; connected when not said. */
    answer: {} as Partial<McpServerStatus>,
    connectGate: undefined as Promise<void> | undefined,
    log: [] as string[],
    servers: {
      saved: async (name: string): Promise<SavedMcpServer | undefined> => settings.saved[name],
      connect: async (name: string, url: string): Promise<McpServerStatus> => {
        settings.log.push(`connect ${name} ${url}`);
        await settings.connectGate;
        servers[name] = settings.answer.status ?? "connected";
        return { name, status: servers[name], ...(settings.answer.error ? { error: settings.answer.error } : {}) };
      },
      disconnect: async (name: string): Promise<void> => {
        settings.log.push(`disconnect ${name}`);
        if (settings.gone) throw new Error("the process ended");
        delete servers[name];
      },
      save: async (name: string, url: string): Promise<void> => {
        settings.log.push(`save ${name}`);
        settings.saved[name] = { url };
      }
    } satisfies MemberMcpServers
  };
  return settings;
}

/** The member's live Claude Code process, as its control requests see it. */
function fakeCli(servers: Record<string, string>, settings: ReturnType<typeof fakeMcpSettings>) {
  const cli = {
    servers,
    sent: [] as Array<Record<string, unknown>>,
    authUrl: AUTH_URL,
    live: true,
    refuse: undefined as string | undefined,
    onReconnect: undefined as ((name: string) => void) | undefined,
    reconnectGate: undefined as Promise<void> | undefined,
    callbackExpected: false,
    refuseCallback: undefined as string | undefined,
    async memberClaudeControl(_conversationId: string, _participantId: string, request: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
      if (!cli.live) return undefined;
      cli.sent.push(request);
      if (cli.refuse && request.subtype === "mcp_authenticate") throw new Error(cli.refuse);
      if (request.subtype === "mcp_status") return { mcpServers: Object.entries(cli.servers).map(([name, status]) => ({ name, status })) };
      if (request.subtype === "mcp_authenticate") return { authUrl: cli.authUrl, requiresUserAction: true, callbackExpected: cli.callbackExpected };
      if (request.subtype === "mcp_oauth_callback_url") {
        if (cli.refuseCallback) throw new Error(cli.refuseCallback);
        return {};
      }
      if (request.subtype === "mcp_reconnect") {
        await cli.reconnectGate;
        cli.onReconnect?.(String(request.serverName));
        return {};
      }
      throw new Error(`unexpected ${String(request.subtype)}`);
    },
    memberClaudeMcp: (): MemberMcpServers | undefined => cli.live ? settings.servers : undefined
  };
  return cli;
}

/** The member's live Codex app-server, as its MCP sign-in requests see it. */
function fakeCodex(servers: Record<string, string>, settings: ReturnType<typeof fakeMcpSettings>) {
  const completions: Array<{ name: string; success: boolean; error?: string; at: number; generation: number }> = [];
  const codex = {
    servers,
    logins: [] as Array<{ name: string; timeoutSecs: number }>,
    authUrl: CODEX_AUTH_URL,
    live: true,
    resultWait: 200,
    /** Bumped when the member's process is replaced: each process hears only its own sign-ins. */
    generation: 0,
    statusOf: undefined as ((name: string) => string | undefined) | undefined,
    complete(name: string, success: boolean, error?: string, at = Date.now()): void {
      completions.push({ name, success, ...(error ? { error } : {}), at, generation: codex.generation });
    },
    memberCodexMcp(): CodexMcpSignIn | undefined {
      if (!codex.live) return undefined;
      const generation = codex.generation;
      return {
        ...settings.servers,
        // Codex lists the servers its thread started; one turned off only by its name.
        servers: async () => Object.entries(codex.servers).filter(([, status]) => status !== "disabled").map(([name, status]) => ({ name, status })),
        server: async (name) => {
          const status = codex.statusOf?.(name) ?? codex.servers[name];
          return status ? { name, status } : undefined;
        },
        login: async (name, timeoutSecs) => {
          codex.logins.push({ name, timeoutSecs });
          return { authUrl: codex.authUrl, loginId: "l1" };
        },
        loginResult: async (name, since, waitMs, signal) => {
          const deadline = Date.now() + Math.min(waitMs, codex.resultWait);
          for (;;) {
            const mine = completions.filter((item) => item.name === name && item.at >= since && item.generation === generation);
            const found = mine.find((item) => item.success) ?? mine.at(-1);
            if (found || Date.now() >= deadline || signal?.aborted) return found ? { success: found.success, ...(found.error ? { error: found.error } : {}) } : undefined;
            await delay(5);
          }
        }
      };
    }
  };
  return codex;
}

export function testService(servers: Record<string, string>, participantPatch: Partial<ChatParticipant> = {}) {
  const participant: ChatParticipant = {
    id: "claude-admin", handle: "admin", roleConfigId: ROLE.id, kind: "claude-code", agentMode: "default",
    permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions()), ...participantPatch
  };
  const conversation: Conversation = {
    id: CHAT_ID, title: "Connector test", kind: "chat", createdAt: NOW, updatedAt: NOW, findings: [],
    messages: [{ id: "m1", role: "user", content: "Look at the crash in Sentry.", createdAt: NOW } as any],
    metadata: { participants: [participant], participantSessions: [] }
  };
  const storage = {
    current: clone(conversation),
    async getConversation(id: string): Promise<Conversation | undefined> {
      return this.current?.id === id ? clone(this.current) : undefined;
    },
    async saveConversation(saved: Conversation): Promise<void> {
      this.current = clone(saved);
    },
    conversationTombstones() {
      return { isDeleted: async () => false, mark: async () => undefined, pendingCopies: async () => [] };
    }
  };
  const settings = {
    async getPublicSettings(): Promise<Record<string, unknown>> {
      return { chatRoleConfigs: [ROLE], chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT };
    }
  };
  const mcp = fakeMcpSettings(servers);
  const cli = fakeCli(servers, mcp);
  const codex = fakeCodex(servers, mcp);
  const cliRunner: any = {
    async detectAgents(): Promise<[]> { return []; },
    memberClaudeControl: cli.memberClaudeControl,
    memberClaudeMcp: cli.memberClaudeMcp,
    memberCodexMcp: codex.memberCodexMcp,
    async run(): Promise<Record<string, unknown>> { throw new Error("No turn expected in this test."); }
  };
  const debugLogs = { async write(): Promise<void> { return undefined; } };
  return { service: new ChatService(storage as never, settings as never, cliRunner as never, debugLogs as never), storage, cli, codex, mcp };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
