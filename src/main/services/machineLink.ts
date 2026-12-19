/**
 * Machine link, desktop side.
 *
 * A cloud machine is a plain client of the User's server (agreements Д1–Д13):
 * its members' turns are asked of it there, it takes them there and writes
 * their replies there, and a Stop reaches it there (ChatService). This desktop
 * dispatches nothing to it. What is left here is the live control between
 * this desktop and the machines it set up, in each machine's room on the
 * server, never stored: the machine's greeting and status (Settings, updates,
 * automatic stop), its scheduled scripts, a picture a member there reads from
 * this desktop, background-task labels, next-prompt suggestions and live
 * progress for this window. And this desktop publishes each machine's
 * settings on the server, sealed for that machine alone.
 */

import type { CliStartDefaultsByKind } from "../../shared/cliStartDefaults";
import type { MachineMaintenanceOp, MachineMaintenanceOperation, MachineReport } from "../../shared/machineMaintenance";
import type { MachineOperationCall } from "./machineLink/machineOperations";
import type { ProjectCopyLink } from "./projectCopy/copier";
import type { MachineMemberRestartSupport, MemberProcessFeature } from "../../shared/memberRestart";
import type { MachineSessionMoveTarget } from "../../shared/memberSessionMove";
import type { ForkToNewChatMachineSupport } from "../../shared/forkToNewChat";
import type { CliModesMachineSupport } from "../../shared/chatAccessModes";
import type { MachineLinkStatus, MachineRecord, MachineScriptsOperation } from "../../shared/machineLink";
import type { MobilePairingPackage } from "../../shared/mobilePairing";
import type { ChatProviderKind, Conversation, ReviewProgress } from "../../shared/types";
import type { MachineRecoveryLinkState } from "./machineRecovery";
import type { MachineActivity } from "./machineLink/activityState";
import { SCRIPTS_REQUEST_TIMEOUT_MS } from "./machineLink/constants";
import type { MachineMemberBackgroundEvent, MachinePromptSuggestionEvent, MachineScriptHost } from "./machineLink/types";
import type { DebugLogService } from "./debugLogs";
import type { MachineLinkDependencies } from "./machineLink/dependencies";
import type { MachineLinkOptions } from "./machineLink/types";
import { createMachineLinkModules, type MachineLinkModules } from "./machineLink/modules";

export type { MachineLinkOptions, MachineMemberBackgroundEvent, MachinePromptSuggestionEvent, MachineScriptHost } from "./machineLink/types";
export { type MachineActivity, machineActivityIsBusy } from "./machineLink/activityState";
export type { MachineLinkStatus };

/** The desktop's link to its machines. The work is done by the parts in ./machineLink. */
export class MachineLinkService {
  private readonly modules: MachineLinkModules;
  private readonly desktopDeviceId: string;

  constructor(
    settings: MachineLinkDependencies["settings"],
    debugLogs: Pick<DebugLogService, "write">,
    options: MachineLinkOptions
  ) {
    this.desktopDeviceId = options.desktopDeviceId;
    this.modules = createMachineLinkModules({ settings, debugLogs, options, now: options.now ?? (() => new Date()) });
  }

  onStatus(listener: (status: MachineLinkStatus[]) => void): () => void {
    return this.modules.machineConnections.onStatus(listener);
  }

  /** A member hosted on a machine started or ended background work; `labels`
   *  empty also when the machine went away (nothing it said holds any more). */
  onMemberBackgroundTasks(listener: (event: MachineMemberBackgroundEvent) => void): () => void {
    return this.modules.machineMessages.onMemberBackgroundTasks(listener);
  }

  /** A member's next-prompt suggestion from the machine that ran its reply. */
  onPromptSuggestion(listener: (event: MachinePromptSuggestionEvent) => void): () => void {
    return this.modules.machineMessages.onPromptSuggestion(listener);
  }

  /** A machine member's live progress, for this window (the phone reads it
   *  from the server, where the machine posts it itself). */
  onProgress(listener: (progress: ReviewProgress) => void): () => void {
    return this.modules.machineMessages.onProgress(listener);
  }

  /** Lets the link check that a picture a machine asks for is in a chat. */
  setConversationLoader(loader: (conversationId: string) => Promise<Conversation | undefined>): void {
    this.modules.machineMessages.setConversationLoader(loader);
  }

  /** Reads the enrolled machines, so the server's roster names them before
   *  any chat activity. */
  loadMachines(): Promise<void> {
    return this.modules.machineConnections.loadMachines();
  }

  start(): Promise<void> {
    return this.modules.machineConnections.start();
  }

  connectMachine(record: MachineRecord, pairingOverride?: MobilePairingPackage): Promise<void> {
    return this.modules.machineConnections.connectMachine(record, pairingOverride);
  }

  /** Closes a machine's connection. It stays enrolled until `forgetMachine`. */
  disconnectMachine(machineId: string): Promise<void> {
    return this.modules.machineConnections.disconnectMachine(machineId);
  }

  /** The machine is no longer enrolled: removed from the app. */
  forgetMachine(machineId: string): Promise<void> {
    return this.modules.machineConnections.forgetMachine(machineId);
  }

  close(): void {
    this.modules.machineConnections.close();
  }

  /** Holds a machine's turns while its runtime is being replaced: the
   *  machine takes no new turn from the User's server meanwhile (they wait
   *  there for the runtime that takes them), and a waiting member's bubble
   *  says why. Each caller gets its own release; turns go on once every
   *  holder let go. */
  holdTurns(machineId: string, reason: string): () => void {
    return this.modules.turnHolds.holdTurns(machineId, reason);
  }

  hasTurnHold(machineId: string): boolean {
    return this.modules.turnHolds.hasTurnHold(machineId);
  }

  /** Why turns asked of this machine wait right now, when this desktop knows. */
  turnWaitReason(machineId: string): string | undefined {
    return this.modules.turnHolds.turnWaitReason(machineId);
  }

  /** Whether this machine's runtime restarts its members' processes, by the
   *  last hello it sent this desktop: "unknown" before any hello, and
   *  "disconnected" while it is not connected (a stopped machine has no
   *  member process to restart). */
  memberRestartSupport(machineId: string, feature?: MemberProcessFeature): MachineMemberRestartSupport {
    return this.modules.machineSupport.memberRestartSupport(machineId, feature);
  }

  /** Whether a machine (by id, or by the AWS instance it runs on) takes and
   *  hands over members' sessions, by the last hello it sent this desktop,
   *  connected or not: its program changes only through this desktop. */
  sessionMoveTarget(target: { machineId?: string; instanceId?: string }): MachineSessionMoveTarget {
    return this.modules.machineSupport.sessionMoveTarget(target);
  }

  /** Whether a machine starts a main session from a copy of a member's
   *  session in another chat (Fork to new chat), by the last hello it sent
   *  this desktop, connected or not: its program changes only through this
   *  desktop. */
  forkToNewChatSupport(machineId: string): ForkToNewChatMachineSupport {
    return this.modules.machineSupport.forkToNewChatSupport(machineId);
  }

  /** Whether a machine runs Codex's Full Access and Plan mode as the menus
   *  set them, by the last hello it sent this desktop, connected or not: its
   *  program changes only through this desktop. */
  cliModesSupport(machineId: string): CliModesMachineSupport {
    return this.modules.machineSupport.cliModesSupport(machineId);
  }

  /** cliModesSupport of every machine that has greeted this desktop, for the
   *  User's server, which holds a phone's or a machine's turns to it. */
  cliModesByMachine(): Record<string, boolean> {
    return this.modules.machineSupport.cliModesByMachine();
  }

  /** The CLIs whose never-asking mode a machine's program runs (its last hello). */
  neverAskingModes(machineId: string): ChatProviderKind[] | undefined {
    return this.modules.machineSupport.neverAskingModes(machineId);
  }

  /** neverAskingModes of every machine that has greeted this desktop, for the User's server. */
  neverAskingByMachine(): Record<string, ChatProviderKind[]> {
    return this.modules.machineSupport.neverAskingByMachine();
  }

  /** Whether a machine delivers generic file attachments (its last hello). */
  fileAttachmentsSupport(machineId: string): "supported" | "outdated" | "unknown" {
    return this.modules.machineSupport.fileAttachmentsSupport(machineId);
  }

  /** fileAttachmentsSupport of every machine that has greeted this desktop. */
  fileAttachmentsByMachine(): Record<string, boolean> {
    return this.modules.machineSupport.fileAttachmentsByMachine();
  }

  /** What each CLI on a machine starts a new session in with that machine's
   *  own config, by the last hello it sent this desktop. */
  cliStartDefaults(machineId: string): CliStartDefaultsByKind | undefined {
    return this.modules.machineSupport.cliStartDefaults(machineId);
  }

  /** Ask a machine to do something with its scheduled scripts and wait for
   *  the answer. Ephemeral and sealed to that machine: a key value travels
   *  only here, never on the server or in settings. */
  scriptsRequest(machineId: string, operation: MachineScriptsOperation, timeoutMs = SCRIPTS_REQUEST_TIMEOUT_MS): Promise<unknown> {
    return this.modules.machineScripts.scriptsRequest(machineId, operation, timeoutMs);
  }

  /** Every machine whose scripts this desktop manages, with whether it is
   *  connected now and runs a runtime that hosts scripts. */
  scriptHosts(): MachineScriptHost[] {
    return this.modules.machineScripts.scriptHosts();
  }

  onScriptsChanged(listener: (machineId: string) => void): () => void {
    return this.modules.machineScripts.onScriptsChanged(listener);
  }

  /** One maintenance operation the machine does itself (machineLink/machineOperations.ts). */
  operateMachine(machineId: string, operation: MachineMaintenanceOperation, call?: MachineOperationCall): Promise<unknown> {
    return this.modules.machineOperations.operate(machineId, operation, call);
  }

  /** The machine's program does this operation itself (its last hello says so). */
  machineSupports(machineId: string, op: MachineMaintenanceOp): boolean {
    return this.modules.machineOperations.supports(machineId, op);
  }

  /** The machine's program updates itself and its watchdog looks after it
   *  (its last hello says so): a machine set up over SSH has moved (2.9). */
  machineUpdatesItself(machineId: string): boolean {
    return this.modules.machineOperations.updatesItself(machineId);
  }

  /** What a project copy through the server uses (projectCopy/copier.ts). */
  projectCopyLink(): ProjectCopyLink {
    const operations = this.modules.machineOperations;
    return {
      supports: (machineId, op) => operations.supports(machineId, op),
      operate: (machineId, operation, call) => operations.operate(machineId, operation, call),
      sendCopyPiece: (machineId, piece) => operations.sendCopyPiece(machineId, piece),
      onCopyAck: (machineId, copyId, listener) => operations.onCopyAck(machineId, copyId, listener),
      copyBacklog: (machineId) => operations.copyBacklog(machineId)
    };
  }

  machineOperationInput(machineId: string, requestId: string, value: string): Promise<void> {
    return this.modules.machineOperations.input(machineId, requestId, value);
  }

  onMachineReport(listener: (machineId: string, report: MachineReport) => void): () => void {
    return this.modules.machineOperations.onReport(listener);
  }

  status(): MachineLinkStatus[] {
    return this.modules.machineConnections.status();
  }

  /** The machines this desktop publishes settings to, and so its plugins
   *  (shared/pluginMirror.ts): the ones it set up. */
  pluginHosts(): MachineLinkStatus[] {
    const own = new Set([...this.modules.machineConnections.connections.values()]
      .filter((connection) => connection.pairing.issuer.originId === this.desktopDeviceId)
      .map((connection) => connection.record.id));
    return this.status().filter((machine) => own.has(machine.machineId));
  }

  /** The device identity of an enrolled machine as its signed hello or its
   *  setup proved it. */
  machineDeviceId(machineId: string): string | undefined {
    return this.modules.machineConnections.machineDeviceId(machineId);
  }

  /**
   * Machine setup reads the identity of the runtime it installs and records
   * it here: from then on the User's server admits it (the roster names it),
   * and its settings can be sealed for it, although it has not connected yet.
   */
  adoptMachineIdentity(machineId: string, identity: { originId: string; publicKeyDerBase64: string }): Promise<void> {
    return this.modules.machineConnections.adoptMachineIdentity(machineId, identity);
  }

  /** True while any connected machine says it is working. The AWS idle stop
   *  asks this before stopping a box. */
  hasActiveMachineWork(awsInstanceId?: string): boolean {
    return this.modules.machineConnections.hasActiveMachineWork(awsInstanceId);
  }

  /** True while scheduled scripts need a machine awake. Asked about one AWS
   *  instance, only the machines on it count, by what they last said even when
   *  the link is down at that moment; otherwise any connected one. */
  machineKeepsAwake(awsInstanceId?: string): boolean {
    return this.modules.machineConnections.machineKeepsAwake(awsInstanceId);
  }

  /** Every hello a machine sends: a (re)connect, a restart, a status change,
   *  or an answer to `machine.hello.request`. */
  onHello(listener: (event: { machineId: string; appVersion?: string; deviceId?: string }) => void): () => void {
    return this.modules.machineConnections.onHello(listener);
  }

  /** What one machine is doing right now, from a hello it sends on request.
   *  Answered with the last known hello when the machine does not reply in
   *  time, and undefined when it is not enrolled or not connected. */
  machineActivity(machineId: string, options: { fresh?: boolean; timeoutMs?: number } = {}): Promise<MachineActivity | undefined> {
    return this.modules.busyMachines.machineActivity(machineId, options);
  }

  /** True while any connected machine is running a turn, asked afresh. */
  anyMachineBusy(options: { timeoutMs?: number } = {}): Promise<boolean> {
    return this.modules.busyMachines.anyMachineBusy(options);
  }

  isMachineConnected(machineId: string): boolean {
    return this.modules.machineConnections.isMachineConnected(machineId);
  }

  /** This desktop's own way into the machine's room on the User's server is
   *  open, so a machine missing there is missing, not hidden by an outage on
   *  this side. */
  reachesRoom(machineId: string): boolean {
    return this.modules.machineConnections.reachesRoom(machineId);
  }

  /** This desktop has its own way into the machine's room and it is down
   *  (MachineConnections.roomLinkDown). */
  roomLinkDown(machineId: string): boolean {
    return this.modules.machineConnections.roomLinkDown(machineId);
  }

  /** Whether the machine's program is in touch, as its room says. */
  presenceState(machineId: string): MachineRecoveryLinkState {
    return this.modules.machineConnections.presenceState(machineId);
  }

  /** The enrollment package for a machine, as the installer writes it to the
   *  machine. Read on demand and never held anywhere else. */
  enrollmentJson(machineId: string): Promise<string> {
    return this.modules.enrollments.enrollmentJson(machineId);
  }

  restoreEnrollment(machineId: string, requestedJson: string, installedJson: string, installedMachineId = machineId): Promise<string> {
    return this.modules.enrollments.restoreEnrollment(machineId, requestedJson, installedJson, installedMachineId);
  }

  /** Resolves on the next hello from this machine that arrives after the call
   *  started. With `expectAppVersion` it also requires that hello to report
   *  that version, so an upgrade is only "done" once the new runtime greeted. */
  waitForConnected(machineId: string, timeoutMs: number, expectAppVersion?: string): Promise<boolean> {
    return this.modules.machineConnections.waitForConnected(machineId, timeoutMs, expectAppVersion);
  }

  // --- settings on the User's server ---------------------------------------

  /** The User's server changed (another one, or the link came back): every
   *  machine's settings are put there again. */
  resetPublishedSettings(): void {
    this.modules.settingsPublication.resetPublishedSettings();
  }

  /**
   * Puts the current settings of every machine this desktop set up on the
   * User's server, sealed for that machine alone (called after a settings
   * save, when the server link starts, and when a machine greets). A machine
   * already given exactly these is not given them again. A machine whose key
   * is not known yet is given them once it is (adoptMachineIdentity, hello).
   */
  syncSettings(): Promise<void> {
    return this.modules.settingsPublication.syncSettings();
  }
}
