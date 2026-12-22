import type { ChatAgentMode, ChatAgentPermissions, ChatAppToolCapability } from "../../../shared/types";

export interface AppMcpActor {
  conversationId: string;
  participantId: string;
  roleConfigId: string;
  roleConfigVersion: number;
  capabilities: ChatAppToolCapability[];
  /** The member's chat has a main session, so no roles: its tools are
   *  described without them (AppMcpToolContract.withoutRoles). */
  mainSessionChat?: boolean;
  clientGenerationId?: string;
  expectedToolNames?: string[];
  triggerMessageId?: string;
  triggerThreadId?: string;
  triggerParentMessageId?: string;
  triggerChatThreadRootId?: string;
  snapshotMaxSequence?: number;
  continuation?: boolean;
  runId?: string;
  turnSegmentId?: string;
  participantRequestDepth?: number;
  participantRequestBatchId?: string;
  chainRootId?: string;
  /** The chains of requests that went out with this turn's own in one turn. */
  combinedChainRootIds?: string[];
  historyMarkdownPath?: string;
  historyJsonPath?: string;
  agentMode?: ChatAgentMode;
  runPermissions?: ChatAgentPermissions;
}

/** Who a request comes from. A grant's update changes the member's record; the token stays. */
export interface McpCaller {
  actor: AppMcpActor;
  token: string;
}

export interface AppMcpConnection {
  url: string;
  token: string;
}

export interface AppMcpTokenGrant extends AppMcpActor {}

export interface AppMcpClientStatus {
  clientGenerationId: string;
  initialized: boolean;
  listedTools: boolean;
  requiredToolsPresent: boolean;
  missingToolNames: string[];
  errored: boolean;
  errorMessage?: string;
  updatedAt: string;
}

export interface AppMcpClientState extends AppMcpClientStatus {
  expectedToolNames: string[];
  listedToolNames: string[];
}

export interface AppMcpDebugLogger {
  write(event: string, payload: Record<string, unknown>): Promise<void>;
}

/** A scheduled script's run, identified by its per-run script token. */
export interface ScriptApiContext {
  scriptId: string;
  runId: string;
}

export interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: unknown;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
}
