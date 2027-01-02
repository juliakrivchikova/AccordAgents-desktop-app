/**
 * Machine link: live, unstored control between a computer and a cloud machine
 * it set up, in that machine's room on the User's server. Nothing here is
 * durable and nothing here is chat content: chats, members' turns, Stops,
 * compactions and settings are the User's server's (agreements Д1, Д4, Д9),
 * which every device reads and writes alike. The room carries only what
 * matters while both ends are there: the machine's greeting and status,
 * its scheduled scripts, a picture a member reads, background-task labels,
 * next-prompt suggestions and live progress for the computer's window.
 *
 * Every message is signed by its sender and sealed for its one recipient
 * (machineControlAuthentication, machineChannelSealing).
 */

import type { MachineBrowserBody, MachineBrowserSettings } from "./machineBrowser";
import type { AwsMachinePowerConfig } from "./machinePower";
import type { MachineAgentSetupPack } from "./machineAgentSetup";
import type { CliStartDefaultsByKind } from "./cliStartDefaults";
import type { ChatBackgroundTask, ChatMessage, ChatProviderKind } from "./types";
import type { MachineProgressFrame } from "./machineProgress";
import type { MachineRuntimeOffer } from "./machineJoin";
import type { MachineCopyAckBody, MachineCopyPieceBody } from "./machineProjectCopy";
import type { TrustedDeviceRecord } from "./machineTrust";
import type { MachinePluginReport, MachinePluginsStateBody } from "./pluginMirror";
import type {
  MachineMaintenanceInputBody, MachineMaintenanceOp, MachineMaintenanceProgressBody, MachineMaintenanceRequestBody,
  MachineMaintenanceResultBody, MachineReport, MachineReportBody
} from "./machineMaintenance";

export const MACHINE_LINK_PROTOCOL = "accord-machine-link-v1";

export interface MachineLinkEnvelope<Body = MachineLinkMessage> {
  protocol: typeof MACHINE_LINK_PROTOCOL;
  /** Unique per message; the receiver dedupes on it. */
  messageId: string;
  sentAt: string;
  body: Body;
}

/** Settings a machine needs to run a participant exactly like the desktop
 *  would: the same roles, rules, saved prompts, participant presets and
 *  environment variables. Published by the computer on the User's server,
 *  sealed for that machine alone; stored with the machine's own secret store. */
export interface MachineSettingsSnapshot {
  version: 1;
  exportedAt: string;
  /** JSON of the desktop's stored settings with secrets removed. */
  settingsJson: string;
  agentEnvironment: Array<{ key: string; value: string }>;
}

/** What the computer publishes for one machine on the User's server, sealed
 *  for that machine alone (the server never opens it). */
export interface MachineSettingsDocument {
  version: 1;
  settings: MachineSettingsSnapshot;
  /** Where each of the computer's projects lives on this machine, by the
   *  computer's path: the folder a member here works in for a chat whose
   *  project is that path. */
  projects: Record<string, string>;
  /** The plugins the computer's CLIs have, for this machine's to have too:
   *  a PluginMirrorSet, read with pluginMirrorSetFromWire so an entry the
   *  machine cannot use never stops the rest of this document. Absent from a
   *  computer from before: the machine keeps its plugins as they are. */
  plugins?: unknown;
  /** Where a main session here may put a new member (MemberPlace[], read with memberPlacesFrom). */
  places?: unknown;
  /** How its members use its browser; absent from a computer that shows none. */
  browser?: MachineBrowserSettings;
  /** What the machine keeps itself to (agreement «единый механизм…», 2.1):
   *  absent from a computer from before. */
  maintenance?: MachineMaintenanceDocument;
}

/** The maintenance part of a machine's document. */
export interface MachineMaintenanceDocument {
  /** The computer's git identity, for commits made on the machine. */
  gitIdentity?: { name?: string; email?: string };
  /** The key the machine stops its own AWS instance with when idle, for an
   *  instance that joined the server by itself (the setup command made it;
   *  an instance set up over SSH got it from its installer). */
  power?: AwsMachinePowerConfig;
  /** The User's agent setup (rules, MCP servers, skills) for a machine that
   *  takes it from here (its hello lists "agents.setup"); checked with
   *  isMachineAgentSetupPack where it is used. */
  agentSetup?: MachineAgentSetupPack;
  /** The server its owner's computer uses now. Another one than the machine
   *  is on: its owner's server moved, and the machine moves to it (2.2). */
  server?: MachineServerAddress;
  /** The machine program its owner's computer ships, for a machine whose
   *  program updates itself (hello.maintenance.updatesItself, 2.6); checked
   *  with isMachineRuntimeOffer where it is used. */
  runtime?: MachineRuntimeOffer;
}

/** A server as a machine pins it: where it is, its id and its key. */
export interface MachineServerAddress {
  url: string;
  hubId: string;
  hubKey: string;
}

export function isMachineServerAddress(value: unknown): value is MachineServerAddress {
  if (!value || typeof value !== "object") return false;
  const address = value as Partial<MachineServerAddress>;
  return typeof address.url === "string" && /^https?:\/\/[A-Za-z0-9.:/_-]+$/.test(address.url) && address.url.length <= 500
    && typeof address.hubId === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(address.hubId)
    && typeof address.hubKey === "string" && /^[A-Za-z0-9+/=]{1,400}$/.test(address.hubKey);
}

export function isMachineSettingsDocument(value: unknown): value is MachineSettingsDocument {
  if (!value || typeof value !== "object") return false;
  const document = value as Partial<MachineSettingsDocument>;
  return document.version === 1 && Boolean(document.settings) && typeof document.settings === "object" &&
    Boolean(document.projects) && typeof document.projects === "object" && !Array.isArray(document.projects) &&
    Object.entries(document.projects as Record<string, unknown>).every(([source, local]) => typeof source === "string" && typeof local === "string" && local.startsWith("/"));
}

export interface MachineHelloBody {
  idleStopWarning?: string;
  /** The User's automatic-stop switch as the machine has it; absent from
   *  runtimes before 1.11.1, which always stop when idle. */
  autoStopEnabled?: boolean;
  type: "machine.hello";
  deviceId: string;
  machineName: string;
  appVersion: string;
  platform: string;
  providers: Array<{ kind: string; installed: boolean; version?: string }>;
  /** Bound to deviceId; exchanged inside the enrolled sealed room. */
  publicKeyDerBase64?: string;
  /** Runs executing on the machine now (an update waits for none). */
  activeRunIds?: string[];
  /** Random id of this runtime process; changes when the machine restarts,
   *  so the desktop can tell a restart from a reconnect. */
  instanceId?: string;
  /** When this runtime process started. */
  instanceStartedAt?: string;
  /** Monotonic start counter kept by the machine on disk; a hello from an
   *  older instance that arrives late is ignored by the desktop. Absent when
   *  the machine could not read or advance it reliably. */
  instanceSequence?: number;
  /** What this machine wrote that the User's server has not taken yet (a
   *  reply, a turn's end), and why it has not: shown on the desktop. */
  unsentWarning?: string;
  /** This runtime hosts scheduled scripts (absent before scripts existed). */
  scriptsSupported?: boolean;
  /** This runtime hands scheduled tasks over and takes them (moveOut…);
   *  absent before, when a moved member's tasks wait for its update. */
  scriptMovesSupported?: boolean;
  /** The maintenance operations this runtime does itself through the
   *  server (shared/machineMaintenance.ts); absent before they existed, when
   *  the computer that set it up maintains it over SSH. */
  maintenance?: {
    operations: MachineMaintenanceOp[];
    /** The stop key this program runs its idle stop with, and the last one
     *  it refused, by their AWS access key ids (no secret). */
    powerKeyId?: string;
    powerKeyRefusedId?: string;
    /** It moves to the server its document names (2.2): its owner's
     *  computer tells it on the server it is on when that server is left. */
    followsServer?: boolean;
    /** Its program updates itself from the release its document names, and
     *  its watchdog swaps a release back that does not confirm (2.6). */
    updatesItself?: boolean;
  };
  /** Its members have a browser, which this computer's panel shows
   *  (shared/machineBrowser.ts). */
  browserSupported?: boolean;
  /** This runtime restarts its members' CLI processes when the User asks
   *  (a turn with request kind "restart"); absent before that existed, when
   *  such a turn would be taken as an ordinary turn of the member. */
  memberRestartSupported?: boolean;
  /** This runtime stops (and with force kills) a member for the chat's main
   *  session on a restart turn that carries `stop`; absent before that
   *  existed, when the turn restarted the member instead. */
  memberStopSupported?: boolean;
  /** This runtime takes a member's session handed over through the User's
   *  server (`sessionHandoff`) and hands one over on a turn with request kind
   *  "session.export"; absent before that existed, when the handoff would be
   *  ignored and the export turn taken as an ordinary turn of the member. */
  sessionMoveSupported?: boolean;
  /** This runtime starts a chat's main session from a copy of one of its
   *  members' sessions in another chat (ChatParticipant.forkOrigin, Fork to
   *  new chat); absent before that existed, when that main session would
   *  start clean without a word. */
  forkToNewChatSupported?: boolean;
  /** This runtime also forks Antigravity ACP sessions (`session/fork`). */
  antigravityForkSupported?: boolean;
  /** This runtime ends such a copy exactly at the message the User forked
   *  from, or starts clean and says why (`forkOrigin.exactCut`, Fork from
   *  here); absent before, when it copied the whole session past it. */
  exactForkCutSupported?: boolean;
  /** This runtime runs Codex's Full Access and Plan mode as the sessions
   *  view's menus set them (src/shared/chatAccessModes.ts); absent before,
   *  when Full Access ran as Ask for approval and Plan mode was dropped. */
  cliModesSupported?: boolean;
  /** The CLIs whose never-asking mode this runtime runs as the menus set it
   *  (agentMode `full-access`): Claude Code's Bypass permissions and
   *  Antigravity's Skip permissions are checked by it
   *  (machineModesUnavailableReason, cliModesTurnRefusal); absent before,
   *  when they ran as Auto. */
  neverAskingModes?: ChatProviderKind[];
  /** This runtime sets a Claude Code member's new permission mode in its live
   *  process while its turn runs (`set_permission_mode`, as Shift+Tab does);
   *  absent before, when the mode applied only to the member's next turn, in
   *  a new process that loses its background work. */
  liveModeChangeSupported?: boolean;
  /** This runtime delivers generic file attachments (`metadata.fileAttachments`)
   *  to its members' turns and MCP tools; absent before that existed, when a
   *  file-bearing turn would reach the member without the file. */
  fileAttachmentsSupported?: boolean;
  /** This runtime gives its members what the User attached to an answer on a card. */
  writtenFilesSupported?: boolean;
  /** What each CLI here starts a new session in with this machine's own
   *  config (src/shared/cliStartDefaults.ts): a new main session that runs
   *  here starts in it, and its composer names its model. Absent from a
   *  runtime from before, or until the CLIs have said. */
  cliStartDefaults?: CliStartDefaultsByKind;
  /** An enabled scheduled script keeps this machine from stopping when idle.
   *  Not a run: the desktop's update gate does not wait on it. */
  keepAwake?: boolean;
  /** How many switched-on scripts keep it awake ("Kept on by 2 scheduled tasks"). */
  keepAwakeScripts?: number;
  /** This runtime installs the plugins its computer publishes with its
   *  settings and reports them (machine.plugins.state); absent before. */
  pluginMirrorSupported?: boolean;
}

export interface MachineHelloAckBody {
  type: "machine.hello.ack";
  desktopDeviceId: string;
  appVersion: string;
  /** The desktop's record id for this machine (the roster on the User's
   *  server says the same: it is what decides which members are its own). */
  machineId?: string;
  /** The name the User gave this machine on the desktop, so what the machine
   *  writes about itself (a script card's "Runs on") uses the same name. */
  machineName?: string;
}

/** The outcome line a compaction of `runId` wrote for this member. */
export function isMachineCompactionLine(message: ChatMessage | undefined, runId: string, participantId: string): boolean {
  return Boolean(message) && typeof message!.id === "string" && message!.role === "system" &&
    message!.metadata?.runId === runId && message!.metadata?.compaction?.participantId === participantId;
}

/** Desktop -> machine: a desktop that just connected asks the machine to
 *  greet it (hello), because the server may seat a restarted desktop in place
 *  of the old one without telling the machine that anything changed. */
export interface MachineHelloRequestBody {
  type: "machine.hello.request";
  desktopDeviceId: string;
}

/** Desktop -> machine: take no new turns from the User's server for now (its
 *  runtime is about to be replaced); turns asked meanwhile wait there for the
 *  runtime that takes them. Lapses by itself at `until`, so a desktop that went
 *  away never leaves the machine idle; sent again while it holds. */
export interface MachineTurnsHoldBody {
  type: "machine.turns.hold";
  reason: string;
  until: string;
}

/** Desktop -> machine: the hold is over; take the turns that waited. */
export interface MachineTurnsReleaseBody {
  type: "machine.turns.release";
}

/** Machine -> desktop: the bytes of a picture this chat carries.
 *
 *  The server's copy of a chat carries an attachment's metadata; a picture
 *  attached on the computer stays there (one the phone sent is a blob on the
 *  server, read from it). Fetched on demand rather than with the chat: a
 *  chat's pictures are far larger than its text and a member usually needs
 *  none of them. */
export interface MachineAttachmentRequestBody {
  type: "machine.attachment.request";
  requestId: string;
  conversationId: string;
  attachmentId: string;
}

/** Desktop -> machine: the answer to one machine.attachment.request. `ok`
 *  false carries why, so the member is told the picture is unavailable rather
 *  than waiting for bytes that will never come. */
export interface MachineAttachmentResultBody {
  type: "machine.attachment.result";
  requestId: string;
  conversationId: string;
  attachmentId: string;
  ok: boolean;
  /** Base64 of this part of the file, present only when ok. */
  dataBase64?: string;
  /** Which part this is, 0-based, and how many the picture has: one frame in
   *  the server's rooms is bounded. Absent on a refusal. */
  part?: number;
  parts?: number;
  mediaType?: string;
  fileName?: string;
  error?: string;
}

/** Raw bytes per machine.attachment.result part: ~2.8 MiB once base64-encoded
 *  and sealed, under the 4 MiB limit of a frame in the server's rooms, and short
 *  enough that the link's other traffic is not held behind one picture. */
export const MACHINE_ATTACHMENT_PART_BYTES = 1_572_864;

/** A member hosted on this machine started or ended background work (Claude
 *  Code `run_in_background`); the full current list, empty when none is left.
 *  Live only, like the CLI's own status line: sent on every change, with a
 *  full list after each hello (see the snapshot below), and dropped by the
 *  desktop when the machine goes away. */
export interface MachineMemberBackgroundBody {
  type: "machine.member.background";
  conversationId: string;
  participantId: string;
  labels: string[];
  /** When each task in `labels` started (ISO, same order; "" when not
   *  known). Missing from a machine on an older runtime. */
  startedAt?: string[];
  /** These tasks keep the member's process on the environment variables it
   *  started with (ChatBackgroundTasksEvent). Missing from an older runtime. */
  environmentPending?: boolean;
  /** The reply that started each task (same order; "" when not known). */
  messageIds?: string[];
  /** Empty because the member's process went away with them running
   *  (ChatBackgroundTasksEvent.lost). */
  lost?: boolean;
}

/** Every member hosted on this machine with background work running now, as
 *  one list that replaces what the machine reported before. Sent after each
 *  hello and when the desktop asks (it reconnected), so nothing that ended or
 *  died meanwhile stays shown. */
export interface MachineMemberBackgroundSnapshotBody {
  type: "machine.member.background.snapshot";
  members: Array<{ conversationId: string; participantId: string; labels: string[]; startedAt?: string[]; messageIds?: string[]; environmentPending?: boolean }>;
}

/** A member's background tasks as the link carries them: names in
 *  `labels` (what every runtime reads) and their starts beside them. */
export function backgroundTasksToWire(tasks: readonly ChatBackgroundTask[]): { labels: string[]; startedAt: string[]; messageIds: string[] } {
  return { labels: tasks.map((task) => task.label), startedAt: tasks.map((task) => task.startedAt ?? ""), messageIds: tasks.map((task) => task.messageId ?? "") };
}

/** The tasks a machine sent, at most 50: a start that is missing, not a
 *  string or not a time is left out (an older runtime sends none). */
export function backgroundTasksFromWire(labels: unknown[], startedAt: unknown, messageIds?: unknown): ChatBackgroundTask[] {
  const starts = Array.isArray(startedAt) ? startedAt : [];
  const replies = Array.isArray(messageIds) ? messageIds : [];
  const tasks: ChatBackgroundTask[] = [];
  labels.forEach((label, index) => {
    if (typeof label !== "string" || tasks.length >= 50) return;
    const start = starts[index];
    const reply = replies[index];
    tasks.push({
      label,
      ...(typeof start === "string" && start && !Number.isNaN(Date.parse(start)) ? { startedAt: start } : {}),
      ...(typeof reply === "string" && reply && reply.length <= 128 ? { messageId: reply } : {})
    });
  });
  return tasks;
}

/** The desktop is back on the link and asks for that list. */
export interface MachineMemberBackgroundRequestBody {
  type: "machine.member.background.request";
}

/** A Claude Code member's next-prompt suggestion, sent by its CLI after a
 *  reply that ran on this machine. Live only: one lost on the way is simply
 *  not offered, as a suggestion the CLI skipped. */
export interface MachineTurnSuggestionBody {
  type: "machine.turn.suggestion";
  conversationId: string;
  runId: string;
  participantId: string;
  suggestion: string;
}

/** One operation on this machine's scheduled scripts, asked by the desktop
 *  that enrolled it. Ephemeral and addressed to one machine: a key value in
 *  setSecret never enters the server, a mailbox or settings. */
export type MachineScriptsOperation =
  | { op: "list" }
  | { op: "revision"; scriptId: string; revisionId?: string }
  | { op: "runs"; scriptId: string }
  | { op: "setSecret"; scriptId: string; name: string; value: string }
  | { op: "deleteSecret"; scriptId: string; name: string }
  | { op: "setEnabled"; scriptId: string; enabled: boolean }
  | { op: "runNow"; scriptId: string }
  | { op: "delete"; scriptId: string }
  | { op: "releaseHeld"; scriptId: string }
  | { op: "discardHeld"; scriptId: string }
  | MachineScriptMoveOperation;

/** A scheduled task moving to another computer with the member that created
 *  it, step by step; the desktop leads (src/main/services/scriptMoves.ts).
 *  Every step may be asked again and then does nothing twice. */
export type MachineScriptMoveOperation =
  /** At the source: it starts no more, and its next part is handed over
   *  (a ScriptMoveOutResult). */
  | { op: "moveOut"; scriptId: string; moveId: string; part: number }
  /** At the destination: a part arrives; with the last one the task is
   *  there, not running yet. */
  | { op: "moveIn"; scriptId: string; moveId: string; part: number; parts: number; dataBase64: string }
  /** At the destination: it runs there from now on. */
  | { op: "moveStart"; scriptId: string; moveId: string }
  /** At the source: it is gone from there. */
  | { op: "moveDone"; scriptId: string; moveId: string }
  /** At either: the source keeps it and runs it again, the destination
   *  drops what arrived. */
  | { op: "moveCancel"; scriptId: string; moveId: string };

/** What the source of a move answers: a part of the task, or why there is
 *  none now (its last run is still going, or it is gone). */
export type ScriptMoveOutResult =
  | { state: "part"; part: number; parts: number; dataBase64: string }
  | { state: "running" }
  | { state: "gone" };

/** What a member on a machine asks about the scheduled tasks of its chat
 *  that run elsewhere: on the User's computer or on another machine. */
export type ChatScriptsElsewhereOperation =
  | { op: "list" }
  | { op: "runs"; scriptId: string }
  | { op: "setEnabled"; scriptId: string; enabled: boolean }
  | { op: "runNow"; scriptId: string }
  | { op: "delete"; scriptId: string };

export interface MachineScriptsRequestBody {
  type: "machine.scripts.request";
  requestId: string;
  /** The runtime instance the desktop last heard from (hello `instanceId`):
   *  the machine refuses a request made for an earlier run of itself. */
  instanceId?: string;
  /** When the desktop stops waiting. The machine refuses the request after
   *  this, so a change the User was told timed out never happens later. */
  expiresAt?: string;
  operation: MachineScriptsOperation;
}

export interface MachineScriptsResultBody {
  type: "machine.scripts.result";
  requestId: string;
  ok: boolean;
  error?: string;
  result?: unknown;
}

/** Machine -> desktop: its scheduled scripts changed; ask for the list again. */
export interface MachineScriptsChangedBody {
  type: "machine.scripts.changed";
}

/** Machine -> desktop: a member on the machine works with the scheduled
 *  tasks of its chat that run elsewhere. The desktop, which reaches every
 *  one of the User's machines, does it for a chat that has a member on that
 *  machine, and only for that chat's tasks; a change comes after the User's
 *  card, or without one when she lets the member manage tasks itself. */
export interface MachineChatScriptsRequestBody {
  type: "machine.chat-scripts.request";
  requestId: string;
  conversationId: string;
  operation: ChatScriptsElsewhereOperation;
}

/** Desktop -> machine: the answer to one machine.chat-scripts.request. */
export interface MachineChatScriptsAnswerBody {
  type: "machine.chat-scripts.answer";
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** Machine -> desktop: a member on the machine saves a value into the
 *  User's Settings → Environment (app_environment_save), which the desktop
 *  keeps. Sealed to the desktop like every frame of the room: the User's
 *  server carries it unread. `replace` only once the User approved that on
 *  the card; a name the desktop lists already is otherwise left as it is. */
export interface MachineEnvironmentSaveBody {
  type: "machine.environment.save";
  requestId: string;
  name: string;
  value: string;
  replace: boolean;
}

/** Machine -> desktop: where a name stands in Settings → Environment, for
 *  the words of a member's card and, before an approved save is claimed,
 *  to know the desktop is there to take it. */
export interface MachineEnvironmentStateBody {
  type: "machine.environment.state";
  requestId: string;
  name: string;
}

/** Desktop -> machine: the answer to one machine.environment.save (an
 *  EnvironmentSaveResult) or machine.environment.state (an
 *  EnvironmentNameState). Never a value. */
export interface MachineEnvironmentAnswerBody {
  type: "machine.environment.answer";
  requestId: string;
  ok: boolean;
  result?: string;
  error?: string;
}

/** Everything the room carries. Live progress is a MachineProgressFrame
 *  ("machine.turn.progress.delta"): one stream per run and connection, the
 *  first frame whole. */
export type MachineLinkMessage =
  | MachineScriptsRequestBody
  | MachineScriptsResultBody
  | MachineScriptsChangedBody
  | MachineHelloBody
  | MachineHelloAckBody
  | MachineHelloRequestBody
  | MachineTurnsHoldBody
  | MachineTurnsReleaseBody
  | MachineProgressFrame
  | MachineAttachmentRequestBody
  | MachineAttachmentResultBody
  | MachineTurnSuggestionBody
  | MachineMemberBackgroundBody
  | MachineMemberBackgroundSnapshotBody
  | MachineMemberBackgroundRequestBody
  | MachineEnvironmentSaveBody
  | MachineEnvironmentStateBody
  | MachineEnvironmentAnswerBody
  | MachineChatScriptsRequestBody
  | MachineChatScriptsAnswerBody
  | MachinePluginsStateBody
  | MachineMaintenanceRequestBody
  | MachineMaintenanceProgressBody
  | MachineMaintenanceInputBody
  | MachineMaintenanceResultBody
  | MachineReportBody
  | MachineCopyPieceBody
  | MachineCopyAckBody
  | MachineBrowserBody;

export type MachineLinkMessageType = MachineLinkMessage["type"];

/** Every message the link accepts. Typed as a table over the union so that a
 *  body added to `MachineLinkMessage` without a row here is a compile error,
 *  not a message both sides silently drop on receipt. */
const MESSAGE_TYPE_TABLE: Record<MachineLinkMessageType, true> = {
  "machine.hello": true,
  "machine.hello.ack": true,
  "machine.hello.request": true,
  "machine.turns.hold": true,
  "machine.turns.release": true,
  "machine.turn.progress.delta": true,
  "machine.attachment.request": true,
  "machine.attachment.result": true,
  "machine.turn.suggestion": true,
  "machine.scripts.request": true,
  "machine.scripts.result": true,
  "machine.scripts.changed": true,
  "machine.member.background": true,
  "machine.member.background.snapshot": true,
  "machine.member.background.request": true,
  "machine.environment.save": true,
  "machine.environment.state": true,
  "machine.environment.answer": true,
  "machine.chat-scripts.request": true,
  "machine.chat-scripts.answer": true,
  "machine.plugins.state": true,
  "machine.maintenance.request": true,
  "machine.maintenance.progress": true,
  "machine.maintenance.input": true,
  "machine.maintenance.result": true,
  "machine.report": true,
  "machine.copy.piece": true,
  "machine.copy.ack": true,
  "machine.browser": true,
};

const MESSAGE_TYPES: ReadonlySet<string> = new Set<string>(Object.keys(MESSAGE_TYPE_TABLE));

export function isMachineLinkEnvelope(value: unknown): value is MachineLinkEnvelope {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Partial<MachineLinkEnvelope>;
  return record.protocol === MACHINE_LINK_PROTOCOL &&
    typeof record.messageId === "string" &&
    record.messageId.trim().length > 0 &&
    typeof record.sentAt === "string" &&
    Boolean(record.body) &&
    typeof record.body === "object" &&
    typeof (record.body as { type?: unknown }).type === "string" &&
    MESSAGE_TYPES.has((record.body as { type: string }).type);
}

export interface MachineLinkStatus {
  machineId: string;
  name: string;
  connected: boolean;
  deviceId?: string;
  lastSeenAt?: string;
  lastHello?: MachineRecord["lastHello"];
  /** Where the plugins it was given stand there, as it last said. */
  plugins?: MachinePluginReport[];
  /** A condition on the machine the User should know about (for example
   *  what it wrote that the server has not taken yet). */
  warning?: string;
}

export interface MachineListResult {
  machines: MachineRecord[];
  status: MachineLinkStatus[];
}

export interface CreateMachineRequest {
  name: string;
}

/** A Server link for a remote VM: whoever creates the VM pastes it. */
export interface CreateMachineInviteResult {
  link: string;
  expiresAt: string;
}

/** Remote → Add machine → On AWS: a new instance that joins the User's
 *  server by itself (no key pair, no inbound port). */
export interface CreateAwsMachineRequest {
  name: string;
  instanceType?: string;
  rootVolumeSizeGb?: number;
  /** An app instance that already is another computer's machine: this
   *  computer adds its own environment to it instead of launching one. */
  instanceId?: string;
}

export interface CreateAwsMachineResult {
  instanceId: string;
  inviteId: string;
}

export interface CreateMachineResult {
  machine: MachineRecord;
  /** The enrollment file contents for the machine runtime (`--enrollment`). */
  enrollmentJson: string;
}

/** What the Machines screen shows about trust: this desktop's own identity,
 *  which is what another device needs to be let in, and the devices that are
 *  already allowed to use this desktop's machines. */
export interface MachineTrustedDevicesResult {
  thisDevice: TrustedDeviceRecord;
  devices: TrustedDeviceRecord[];
}

export interface SaveTrustedDeviceRequest {
  deviceId: string;
  publicKeyDerBase64: string;
  role: "desktop" | "phone";
  name: string;
}

export interface MachineEnrollmentRequest {
  id: string;
}

export interface RemoveMachineRequest {
  id: string;
}

/** A machine that has not been active for 10 days or more. While it is kept,
 *  the desktop keeps every chat change for it, so the User is asked whether it
 *  is still in use. */
export interface MachineInactivityQuestion {
  machineId: string;
  name: string;
  inactiveDays: number;
  /** An encrypted VM: Remove first says that its disk cannot be opened again. */
  encrypted?: boolean;
}

export interface AnswerMachineInactivityRequest {
  machineId: string;
  answer: "keep" | "remove";
}

/** An enrolled machine as the desktop stores it. The pairing package carries
 *  the relay room, the seal key, and the capability fingerprint. */
/** The key a machine signs with: from its hello, or recorded at setup
 *  before it first connected. */
export function machineSigningKey(record: Pick<MachineRecord, "lastHello" | "devicePublicKeyDerBase64">): string | undefined {
  return record.lastHello?.publicKeyDerBase64 ?? record.devicePublicKeyDerBase64;
}

/** The machine is reached only through its owner's server: it joined by a
 *  Server link or by its AWS identity, or it was set up over SSH and has
 *  moved, its program updating itself (agreement «единый механизм
 *  обслуживания машин через сервер», 2.9). */
export function machineThroughServer(record: Pick<MachineRecord, "joinedByLink" | "lastHello">): boolean {
  return Boolean(record.joinedByLink) || record.lastHello?.maintenance?.updatesItself === true;
}

export interface MachineRecord {
  id: string;
  name: string;
  /** Stable association with the existing AWS instance; survives setup retries. */
  awsInstanceId?: string;
  /** A machine that joined by a Server link (a remote VM): the link's id. */
  joinedByLink?: string;
  /** Relay device id of the machine (its chat-event origin id) once it has
   *  connected; empty until the first hello. */
  deviceId: string;
  /** The key the machine signs with, recorded at setup: the User's hub admits
   *  the machine by it before its first hello. */
  devicePublicKeyDerBase64?: string;
  pairingKey: string;
  createdAt: string;
  lastSeenAt?: string;
  /** Its owner's server moved: until it greets on the new one, its document
   *  on the server it is on tells it where to go (agreement «единый
   *  механизм…», 2.2). */
  serverMove?: { from: MachineServerAddress; since: string };
  lastHello?: Omit<MachineHelloBody, "type">;
  /** Where the plugins it was given stand there, as it last said
   *  (machine.plugins.state), kept for while it is away. */
  plugins?: MachinePluginReport[];
  /** How it said it is, last time (machine.report), kept for while it is away. */
  lastReport?: MachineReport;
}
