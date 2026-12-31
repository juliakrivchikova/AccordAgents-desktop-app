import type { ScriptSchedule } from "./scriptSchedule";
import { APP_SCRIPTS_REQUEST_CHANGE_TOOL } from "./appMcpToolContracts/toolNames";
import type { AppText } from "./i18n/appText";

export type { ScriptSchedule } from "./scriptSchedule";

/** v1 runtimes. `node` runs the host's Node.js (on the desktop, `node` from
 *  the User's PATH); `bash` uses /bin/bash. */
export type ScriptRuntime = "node" | "bash";

export const SCRIPT_RUNTIMES: readonly ScriptRuntime[] = ["node", "bash"];

/** Windows has no bash of its own. */
export function scriptRuntimeRunsOn(runtime: ScriptRuntime, platform: string): boolean {
  return runtime !== "bash" || platform !== "win32";
}
export const SCRIPT_MAX_FILES_BYTES = 64 * 1024;
export const SCRIPT_MAX_FILES = 16;
export const SCRIPT_MIN_TIMEOUT_SECONDS = 10;
export const SCRIPT_DEFAULT_TIMEOUT_SECONDS = 300;
export const SCRIPT_MAX_TIMEOUT_SECONDS = 3600;
export const SCRIPT_MAX_CHATS = 10;
/** Every post counts here, mentions or not: a looping script must not flood
 *  a chat. Posts over a limit wait and go out together once it allows, up to
 *  a held maximum. */
export const SCRIPT_MAX_MESSAGES_PER_RUN = 20;
export const SCRIPT_MAX_MESSAGES_PER_HOUR = 60;
export const SCRIPT_MAX_HELD_MESSAGES = 100;
export const SCRIPT_MAX_WAKEUPS_PER_HOUR = 60;
export const SCRIPT_OUTPUT_TAIL_CHARS = 4096;
export const SCRIPT_MESSAGE_MAX_CHARS = 8000;
export const SCRIPT_SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const RESERVED_SECRET_NAMES = new Set(["PATH", "HOME", "LANG", "TZ", "BASH_ENV", "ENV", "BASHOPTS", "SHELLOPTS", "IFS", "PS4", "CDPATH"]);
const RESERVED_SECRET_PREFIXES = ["ACCORD_", "NODE_", "LD_", "DYLD_", "LC_"];

/** Names a key may not take: they would change how the interpreter starts
 *  or what it loads, so the code that runs could differ from the approved
 *  files (NODE_OPTIONS, BASH_ENV, DYLD_INSERT_LIBRARIES, PATH...). */
export function isReservedScriptSecretName(name: string): boolean {
  return RESERVED_SECRET_NAMES.has(name) || RESERVED_SECRET_PREFIXES.some((prefix) => name.startsWith(prefix));
}
/** The host id of the desktop app itself. A machine's own records carry
 *  `machine:<its device id>`; the desktop shows them under the machine's
 *  record id (the `homeMachineId` its members carry), and every desktop
 *  request that names a host uses that record id. */
export const SCRIPT_DESKTOP_HOST_ID = "desktop";

/** A host named inside a sentence, as cards and agents read it. */
export function machineScriptHostPhrase(machineName: string): string {
  return `the machine ${machineName}`;
}

export interface ScriptFile {
  /** Relative path inside the script's own directory, e.g. "watch.mjs". */
  path: string;
  content: string;
}

/** A file of a proposal: its text, or the file on the member's host that
 *  holds it, which the app reads there as it takes the proposal. */
export type ScriptFileSource = ScriptFile | { path: string; fromFile: string };

/** What a script may do through the script API. Bound to stable ids. */
export interface ScriptPermissions {
  /** Chats the script may post into. v1: existing chats only. */
  chatIds: string[];
  /** Members the script may mention (and so start). */
  participantIds: string[];
  /** Messages that mention anyone, per rolling hour, as the member that
   *  created the task set it; the rest wait and go out together. */
  maxWakeupsPerHour: number;
}

export type ScriptRunStatus =
  | "ok"
  | "failed"
  | "timeout"
  | "skipped"
  | "blocked"
  | "missed"
  | "interrupted"
  | "stopped";

export type ScriptHealth =
  | "needs-approval"
  | "waiting-for-keys"
  | "off"
  | "failing"
  | "blocked"
  | "holding-messages"
  | "ok"
  | "never-run";

/** One history row. Consecutive runs with the same status and no message
 *  sent share a row, so an every-minute script writes a few rows a day. */
export interface ScriptRunRow {
  id: string;
  status: ScriptRunStatus;
  count: number;
  firstAt: string;
  lastAt: string;
  exitCode?: number | null;
  messagesSent: number;
  /** Last output of the latest run in this row, with the script's own key
   *  values replaced by "•••". Kept only for the most recent rows. */
  outputTail?: string;
  detail?: string;
}

export interface ScheduledScriptSummary {
  id: string;
  name: string;
  description: string;
  hostId: string;
  hostLabel: string;
  /** The host inside a sentence: "this Mac", "this computer" or a machine name. */
  hostPhrase: string;
  runtime: ScriptRuntime;
  entry: string;
  schedule: ScriptSchedule;
  scheduleText: AppText;
  timeoutSeconds: number;
  secretNames: string[];
  /** Names of keys that already have a value. Values never leave the host. */
  savedSecretNames: string[];
  /** Keys the task takes from Settings → Environment at each run, by name,
   *  and those Settings → Environment does not have now. */
  environmentNames?: string[];
  missingEnvironmentNames?: string[];
  permissions: ScriptPermissions;
  /** Chat titles and member handles for display; ids stay authoritative. */
  chatLabels: Record<string, string>;
  participantLabels: Record<string, string>;
  enabled: boolean;
  approved: boolean;
  approvedAt?: string;
  pendingApprovalId?: string;
  createdByParticipantId: string;
  createdByLabel?: string;
  createdInChatId: string;
  health: ScriptHealth;
  lastRunAt?: string;
  lastRunStatus?: ScriptRunStatus;
  nextRunAt?: string;
  running: boolean;
  /** On its way to another computer with its member: it leaves this host
   *  (`out`), or is here and not started yet (`in`). */
  moving?: "in" | "out";
  /** Where it moves once that computer is connected (the desktop knows). */
  movesTo?: string;
  heldMessageCount: number;
  lastError?: string;
  /** False for a machine's script while that machine is away: the summary
   *  is the last one it gave, and controls wait until it is back. */
  hostReachable?: boolean;
}

export type ScriptChangeOperation = "create" | "update" | "delete" | "enable" | "disable";

/** What the agent sends to `app_scripts_request_change`. */
export interface ScriptChangeToolRequest {
  op: ScriptChangeOperation | "run_now";
  scriptId?: string;
  name?: string;
  description?: string;
  runtime?: ScriptRuntime;
  entry?: string;
  files?: ScriptFileSource[];
  schedule?: ScriptSchedule;
  timeoutSeconds?: number;
  secretNames?: string[];
  /** Settings → Environment variables the script gets at each run with
   *  their current value, by the same name. */
  environmentNames?: string[];
  /** Chat ids; the current chat is used when omitted. */
  chatIds?: string[];
  /** Member handles or ids the script may mention. */
  members?: string[];
  maxWakeupsPerHour?: number;
  reason?: string;
}

/** The approval record's request: everything the card shows except the
 *  code, which the card fetches from the host by revision id (the files can
 *  be 64 KB and must stay out of conversation metadata). */
export interface ChatScriptChangeRequest {
  kind: "script-change";
  op: ScriptChangeOperation;
  scriptId: string;
  revisionId?: string;
  contentHash?: string;
  name: string;
  description: string;
  hostId: string;
  hostLabel: string;
  hostPhrase: string;
  runtime: ScriptRuntime;
  entry: string;
  schedule: ScriptSchedule;
  scheduleText: AppText;
  timeoutSeconds: number;
  secretNames: string[];
  /** Keys from Settings → Environment: nothing to enter on the card. */
  environmentNames?: string[];
  permissions: ScriptPermissions;
  chatLabels: Record<string, string>;
  participantLabels: Record<string, string>;
  fileCount: number;
  totalBytes: number;
  reason?: string;
  /** Switching on: the keys that were not saved when it was proposed, which
   *  the User enters on its card (on the desktop, which saves them straight
   *  to the computer that runs the task). */
  keysToEnter?: string[];
}

/** The one shape check for a script approval's request, shared by the main
 *  process and the renderer so they cannot disagree about a stored card. */
export function isChatScriptChangeRequest(value: unknown): value is ChatScriptChangeRequest {
  const candidate = value as Partial<ChatScriptChangeRequest> | undefined;
  return Boolean(
    candidate &&
    typeof candidate === "object" &&
    candidate.kind === "script-change" &&
    (candidate.op === "create" || candidate.op === "update" || candidate.op === "delete" || candidate.op === "enable" || candidate.op === "disable") &&
    typeof candidate.scriptId === "string" &&
    typeof candidate.name === "string" &&
    Array.isArray(candidate.secretNames) &&
    candidate.schedule && typeof candidate.schedule === "object" &&
    candidate.permissions && typeof candidate.permissions === "object" &&
    Array.isArray(candidate.permissions.chatIds) &&
    Array.isArray(candidate.permissions.participantIds)
  );
}

/** True for proposals whose approval installs code: those need the code on
 *  screen, so the phone (which cannot show it yet) may only decline them. */
export function scriptChangeInstallsCode(request: ChatScriptChangeRequest): boolean {
  return request.op === "create" || request.op === "update";
}

/** True for switching on a task whose keys the User enters on its card:
 *  only the desktop takes them, so the phone may only decline it. */
export function scriptChangeTakesKeys(request: ChatScriptChangeRequest): boolean {
  return request.op === "enable" && (request.keysToEnter?.length ?? 0) > 0;
}

/** The one rule for "only the desktop may approve this": a scripts card that
 *  installs code (shown only there), one that takes keys (typed only there),
 *  or one too damaged to tell. */
export function approvalInstallsScriptCode(approval: { toolName?: string; request?: unknown } | undefined): boolean {
  return approval?.toolName === APP_SCRIPTS_REQUEST_CHANGE_TOOL &&
    (!isChatScriptChangeRequest(approval.request) || scriptChangeInstallsCode(approval.request) || scriptChangeTakesKeys(approval.request));
}

export interface ScriptRevisionContent {
  scriptId: string;
  revisionId?: string;
  runtime: ScriptRuntime;
  entry: string;
  files: ScriptFile[];
  contentHash: string;
}

/** `hostId` says where the script lives: absent or "desktop" for this
 *  computer, a machine's id for a script on that machine. */
export interface ScriptIdRequest {
  scriptId: string;
  hostId?: string;
}

export interface GetScriptRevisionRequest {
  scriptId: string;
  hostId?: string;
  /** Omit for the approved (installed) files. */
  revisionId?: string;
}

export interface SetScriptSecretRequest {
  scriptId: string;
  hostId?: string;
  name: string;
  value: string;
}

export interface DeleteScriptSecretRequest {
  scriptId: string;
  hostId?: string;
  name: string;
}

export interface SetScriptEnabledRequest {
  scriptId: string;
  hostId?: string;
  enabled: boolean;
}

export interface ScriptsUpdatedEvent {
  scripts: ScheduledScriptSummary[];
}

/** Body of `POST /script-api/messages`. */
export interface ScriptApiPostMessageRequest {
  chatId: string;
  text: string;
  /** Member handles ("@taylor" or "taylor") or ids to start. */
  mentions?: string[];
  /** Same key within 24 h posts once. */
  idempotencyKey?: string;
}

export interface ScriptApiPostMessageResult {
  ok: true;
  status: "posted" | "duplicate" | "held";
  messageId?: string;
  heldCount?: number;
}

export function scriptHealthLabel(health: ScriptHealth): AppText {
  switch (health) {
    case "needs-approval": return "Needs approval";
    case "waiting-for-keys": return "Waiting for keys";
    case "off": return "Off";
    case "failing": return "Failing";
    case "blocked": return "Blocked";
    case "holding-messages": return "Messages waiting";
    case "ok": return "OK";
    case "never-run": return "Not run yet";
  }
}
