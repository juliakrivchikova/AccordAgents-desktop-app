import type { ChatScriptChangeRequest } from "../../../shared/scripts";
import type { ChatScriptFollowUpLink } from "../../../shared/types";
import type { MachineHostAdmission } from "../machineHostPower";
import type { ScriptSecretStore, ScriptStore } from "../scriptStore";

export class ScriptApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ScriptApiError";
  }
}

export interface ScriptChatParticipant {
  id: string;
  handle: string;
  /** The machine it runs on; absent on the User's computer. */
  homeMachineId?: string;
  /** False when the member runs on another host than this one. */
  runsHere?: boolean;
}

export interface ScriptChatInfo {
  id: string;
  title: string;
  archived: boolean;
  participants: ScriptChatParticipant[];
}

/** What the script service needs from the chat side. */
export interface ScriptChatGateway {
  describeChat(chatId: string): Promise<ScriptChatInfo | undefined>;
  postScriptMessage(input: {
    conversationId: string;
    scriptId: string;
    scriptName: string;
    /** The member that created the task. */
    owner: { conversationId: string; participantId: string };
    content: string;
    participantIds: string[];
    /** The request its creator's replies to this message follow up. */
    followUpOf?: ChatScriptFollowUpLink;
  }): Promise<{ messageId: string }>;
}

/** Settings → Environment as scheduled tasks read it. */
export interface ScriptEnvironmentSource {
  /** The value of each named variable that is there and switched on. */
  values(names: readonly string[]): Promise<Record<string, string>>;
  /** The names that are there and switched on, without their values. */
  names(): Promise<string[]>;
}

/** The local script API's tokens, served by AppMcpService. */
export interface ScriptApiTokenIssuer {
  scriptApiUrl(): string | undefined;
  issueScriptToken(context: { scriptId: string; runId: string }): string;
  revokeScriptToken(token: string): void;
}

export interface ScriptServiceOptions {
  store: ScriptStore;
  secrets: ScriptSecretStore;
  hostId: string;
  hostLabel: string;
  /** The host inside a sentence, e.g. "this Mac". */
  hostPhrase: string;
  tokens: ScriptApiTokenIssuer;
  chat: ScriptChatGateway;
  /** Settings → Environment on this host (a machine: as the computer last
   *  published it): the current value of each named variable that is there
   *  and switched on. Read at every run, so a changed variable reaches the
   *  next run. Absent: a task that takes one waits for it. */
  environment?: ScriptEnvironmentSource;
  /** How to start a `node` script: `node` from the User's PATH on the
   *  desktop (the packaged app cannot run as Node), the Node running the
   *  machine runtime on a machine. */
  node: { command: string; env: Record<string, string> };
  bash?: string;
  /** The system this host runs on (this process's own when absent). */
  platform?: NodeJS.Platform;
  now?: () => number;
  tickMs?: number;
  bootAt?: () => number;
  /** Start time of a live process, for checking a recorded pid before a kill. */
  processStartedAt?: (pid: number) => Promise<number | undefined>;
  /** Host-wide admission (a cloud machine): refuses new work while the
   *  instance is committed to stopping. */
  admit?: (what: string) => Promise<MachineHostAdmission> | MachineHostAdmission;
  debugLog?: (event: string, payload: Record<string, unknown>) => void;
  onChanged?: () => void;
}

export interface ProposeScriptChangeInput {
  conversationId: string;
  requesterParticipantId: string;
  requesterLabel: string;
  /** The request the member was answering in the turn it proposes from. */
  servesRequestMessageId?: string;
  request: unknown;
}

export type ProposeScriptChangeResult =
  | { kind: "approval"; request: ChatScriptChangeRequest; summary: string; missingSecretNames: string[] }
  | { kind: "ran"; scriptId: string; name: string };

export interface RunningScript {
  runId: string;
  controller: AbortController;
  token: string;
  messagesSent: number;
  /** Posts accepted by the per-run check but not finished yet. */
  messagesInFlight: number;
  secretValues: string[];
  stopReason?: "stopped" | "interrupted";
  done: Promise<void>;
}
