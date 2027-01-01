import { userDataPath } from "../../../platform";
import { normalizeChatAgentPermissions, chatAgentModeForKind } from "../../../../shared/agentPermissions";
import { cliProviderMetadata } from "../../../../shared/cliReadiness";
import { insertsNeedChoice, insertsTotal, movedTokensText, providerSwitchReasonText, providerSwitchTokenEstimate, providerSwitchVerdict } from "../../../../shared/providerSwitch";
import { normalizeChatReasoningEffort } from "../../../../shared/reasoningEffort";
import { compareSnapshots, measureSnapshot, snapshotForTarget } from "../../../../shared/sessionSnapshot";
import type {
  ChatAgentPermissions, ChatParticipant, ChatParticipantProviderSpan, ChatParticipantSession, ChatProviderKind, ChatProviderSwitchCheck,
  ChatProviderSwitchRestore, CheckChatProviderSwitchRequest, CliProviderHost, Conversation, ProviderSwitchTarget, ProviderSwitchTargetVerdict,
  ProviderSwitchVerdict, SessionInsertsMode, SessionInsertsSummary, SessionSnapshot, SessionSnapshotMeasure, SessionTransferBlock, SessionUnknownKind,
  SwitchChatParticipantProviderRequest
} from "../../../../shared/types";
import type { CliAgentRunner } from "../../cliAgents";
import { commandEnvironment, ensureLoginShellEnvPrimed } from "../../command";
import { bareCliVersion, importDifferences, importSupported, transcriptAdapterFor, type TranscriptLocation } from "../../cliAgents/transcripts";
import { snapshotFingerprint } from "../../cliAgents/transcripts/inserts";
import type { TranscriptAdapter } from "../../cliAgents/transcripts/types";
import { imageHeadDimensions } from "../attachments/imageRecords";
import { paperToolNamesOf } from "../sessions/paperToolNames";
import { chatFolderPath } from "../store/chatFolder";
import { createChatMessage } from "../store/messages";
import { chatParticipants, chatSessions } from "./identity";
import { providerSwitchTargetLimits } from "./providerSwitchLimits";
import { runPathForParticipant } from "./roleRuntime";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** A switch the User asked for, kept a while by its id: asking again (a lost answer) reads it, never redoes it. */
const OPERATION_MEMORY_MS = 10 * 60_000;
/** How long a CLI's format, read from its own newest records, is taken as read: the menu asks for each model. */
const FORMAT_CHECK_MS = 60_000;

/** Where a member's session is, and the target's would be: the folder its CLI runs it in, and the chat's own. */
interface SessionPlace {
  cwd: string;
  extraCwds: string[];
}

/** The session a switch moves: the member's own, or (until its first turn
 *  after a switch, while it is unchanged) the one from before that switch. */
interface SourceSession {
  /** The member as bound to that session. */
  member: ChatParticipant;
  session: ChatParticipantSession;
  /** The record it was kept in: the member's current session is then a copy, removed once the switch is done. */
  restore?: ChatProviderSwitchRestore;
}

/** The source session read for a move: as it goes without asking, or per choice when the User decides on its inserts. */
interface SourceReading {
  /** No inserts, or only tools it loaded (as their names): moves without asking. */
  auto?: { snapshot: SessionSnapshot; mode: SessionInsertsMode; inserts?: SessionInsertsSummary };
  /** Inserts the User chooses for: the session read each way. */
  choice?: { inserts: SessionInsertsSummary; byMode: Record<SessionInsertsMode, SessionSnapshot> };
}

/** The session moved and how, for the new session's record. */
interface MovedSession {
  source: SourceSession;
  newSessionId: string;
  movedBytes: number;
  mode: SessionInsertsMode;
  fingerprint: string;
  /** The new session as read back right after it was written. */
  copyFingerprint: string;
  inserts?: SessionInsertsSummary;
}

/**
 * Moves a member's CLI session to another provider (docs/design/
 * provider-switch): the member stays itself (id, handle, tasks), only its
 * provider and model change. The session as its CLI holds it now is read
 * from the CLI's own record, written into a fresh session of the target,
 * read back and compared before anything changes; only then is the member
 * moved, in one save. Nothing is summarized or cut: a session that cannot
 * move whole does not move, and the menu says why.
 */
export class ProviderSwitches {
  private readonly operations = new Map<string, Promise<Conversation | undefined>>();
  private readonly formatChecks = new Map<string, { until: number; changed: Promise<boolean> }>();
  /** Each CLI's reader and writer of its own session record; tests put their own. */
  adapterFor: (kind: ChatProviderKind) => TranscriptAdapter = transcriptAdapterFor;
  /** Told the kinds of records a CLI's session held that the app does not know; nothing waits for it. */
  onUnknownRecords?: (cli: ChatProviderKind, kinds: readonly SessionUnknownKind[]) => void;

  constructor(
    private readonly chat: Pick<
      ChatModules,
      "agentEnvironment" | "appMcpGrants" | "backgroundTasks" | "host" | "memberMoves" | "memberRestart" | "memberSessions" | "members" | "store" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "settings">
  ) {}

  /** What each target would be for the member's session as it is now: the menu's offer. Reads the session; changes nothing. */
  async check(request: CheckChatProviderSwitchRequest): Promise<ChatProviderSwitchCheck> {
    const conversation = await this.chat.store.requireChat(request.conversationId);
    const participant = this.memberOf(conversation, request.participantId);
    const generation = participant.providerGeneration ?? 0;
    const elsewhere = this.elsewhereBlock(participant);
    if (elsewhere) return { generation, source: elsewhere, verdicts: [] };
    if (this.busyText(conversation, participant)) return { generation, source: { code: "busy" }, verdicts: [] };
    const session = this.currentSession(conversation, participant);
    const kept = session ? await this.keptSource(conversation, participant, session) : undefined;
    const source = kept?.source ?? (session ? { member: participant, session } : undefined);
    const read = source ? await this.readSource(conversation, source) : undefined;
    if (read && !read.ok) return { generation, source: read.block, verdicts: [] };
    const reading = read?.reading;
    const verdicts = await Promise.all(request.targets.map(async (target): Promise<ProviderSwitchTargetVerdict> => {
      if (kept && isRestoreTarget(kept.source.restore!, target)) {
        return { target, verdict: await this.restoreVerdict(participant, kept.snapshot, kept.source.restore!, target), restore: true };
      }
      if (!reading?.choice) return { target, verdict: await this.verdictFor(participant, reading?.auto?.snapshot, target) };
      const byInserts: Partial<Record<SessionInsertsMode, ProviderSwitchVerdict>> = {};
      for (const [mode, snapshot] of Object.entries(reading.choice.byMode) as Array<[SessionInsertsMode, SessionSnapshot]>) {
        byInserts[mode] = await this.verdictFor(participant, snapshot, target);
      }
      const offered = byInserts.text?.available ? byInserts.text : byInserts.drop?.available ? byInserts.drop : byInserts.text;
      return { target, verdict: offered!, byInserts };
    }));
    return { generation, ...(reading?.choice ? { inserts: reading.choice.inserts } : {}), verdicts };
  }

  /** Moves the member's session to `target`; a repeated request with the same operation id gets the first one's outcome. */
  switchProvider(request: SwitchChatParticipantProviderRequest): Promise<Conversation | undefined> {
    const known = this.operations.get(request.operationId);
    if (known) return known;
    const operation = this.runSwitch(request);
    this.operations.set(request.operationId, operation);
    const forget = (): void => {
      setTimeout(() => this.operations.delete(request.operationId), OPERATION_MEMORY_MS).unref?.();
    };
    operation.then(forget, forget);
    return operation;
  }

  private async runSwitch(request: SwitchChatParticipantProviderRequest): Promise<Conversation | undefined> {
    const first = await this.chat.store.requireChat(request.conversationId);
    const member = this.memberOf(first, request.participantId);
    const label = `@${member.handle}`;
    if (first.metadata.archived === true) throw new Error("This chat is archived. Unarchive it to change its members.");
    this.refuseStale(member, request);
    this.refuseSameBinding(member, request.target);
    const elsewhere = this.elsewhereBlock(member);
    if (elsewhere) throw new Error(`Could not switch ${label}: ${providerSwitchReasonText({ reason: elsewhere.code, neededTokens: 0 })}.`);
    this.refuseBusy(first, member);
    // Its turns wait for the switch: a message sent meanwhile goes to the provider it ends on.
    const reservation = this.chat.turnQueue.reserveParticipantTurn(first.id, member.id, "exclusive", { operation: true });
    let imported: { location: TranscriptLocation; kind: ChatProviderKind } | undefined;
    let committed = false;
    try {
      await reservation.wait();
      const conversation = await this.chat.store.requireChat(request.conversationId);
      const current = this.memberOf(conversation, request.participantId);
      this.refuseStale(current, request);
      this.refuseBusy(conversation, current);
      const session = this.currentSession(conversation, current);
      // Until its first turn after a switch, its session from before it is the one that moves (or comes back).
      const kept = session ? await this.keptSource(conversation, current, session) : undefined;
      const copy = kept && session ? await this.locationOf(conversation, current, session) : undefined;
      let saved: Conversation;
      let movedBytes = 0;
      if (kept && isRestoreTarget(kept.source.restore!, request.target)) {
        const verdict = await this.restoreVerdict(current, kept.snapshot, kept.source.restore!, request.target);
        if (!verdict.available) throw new Error(`Could not switch ${label}: ${providerSwitchReasonText(verdict)}.`);
        saved = await this.commitRestore(conversation, current, kept.source.restore!, request);
      } else {
        const targetMember = await this.memberOnTarget(current, request.target);
        const source = kept?.source ?? (session ? { member: current, session } : undefined);
        let moved: MovedSession | undefined;
        if (source) {
          const read = await this.readSource(conversation, source);
          if (!read.ok) throw new Error(`Could not switch ${label}: ${this.blockText(read.block)}.`);
          const chosen = chosenReading(read.reading, request, label);
          const verdict = await this.verdictFor(current, chosen.snapshot, request.target, true);
          if (!verdict.available) throw new Error(`Could not switch ${label}: ${providerSwitchReasonText(verdict)}.`);
          const snapshot = snapshotForTarget(chosen.snapshot, request.target.kind, request.target.hostId);
          movedBytes = measureSnapshot(snapshot).textBytes;
          const place = this.placeOf(conversation, targetMember);
          const env = await this.runEnvOf(targetMember);
          const adapter = this.adapterFor(request.target.kind);
          const cliVersion = await this.cliVersion(request.target.kind);
          const made = await adapter.importSession({ snapshot, cwd: place.cwd, extraCwds: place.extraCwds, env, model: targetMember.model, cliVersion });
          imported = { kind: request.target.kind, location: { sessionId: made.sessionId, cwd: place.cwd, extraCwds: place.extraCwds, env } };
          await this.verifyImport(snapshot, imported.location, request.target.kind, label);
          const written = await this.exportSession(conversation, targetMember, { sessionId: made.sessionId, participantKind: request.target.kind });
          if (!written.ok) throw new Error(`Could not switch ${label}: the new session could not be read back (${written.block.code}).`);
          moved = {
            source, newSessionId: made.sessionId, movedBytes, mode: chosen.mode, fingerprint: snapshotFingerprint(chosen.snapshot),
            copyFingerprint: snapshotFingerprint(written.snapshot), ...(chosen.inserts ? { inserts: chosen.inserts } : {})
          };
        }
        saved = await this.commit(conversation, { member: current, targetMember, oldSession: session }, request, moved);
      }
      committed = true;
      // A process of its old binding would answer from the old session.
      await this.chat.agentEnvironment.closeWarmAgentsForParticipant(conversation.id, current.id);
      // Its app tool connection goes with it: a new process started on that one reads as having no app tools, and its session is dropped.
      this.chat.appMcpGrants.forget(conversation.id, current.id);
      this.chat.memberSessions.clearReplacedSessionState(conversation.id, current.id);
      // The copy the last switch made is no one's now: its session from before that switch moved or came back.
      if (copy) await this.adapterFor(current.kind).discardSession(copy).catch(() => undefined);
      void this.deps.debugLogs.write("chat.provider-switch.done", {
        conversationId: conversation.id, participantId: current.id, operationId: request.operationId,
        from: current.kind, to: request.target.kind, movedBytes, imported: imported !== undefined, restored: Boolean(kept) && imported === undefined
      });
      return saved;
    } catch (error) {
      void this.deps.debugLogs.write("chat.provider-switch.failed", {
        conversationId: request.conversationId, participantId: request.participantId, operationId: request.operationId,
        to: request.target.kind, message: error instanceof Error ? error.message : String(error)
      });
      throw error;
    } finally {
      if (imported && !committed) await this.adapterFor(imported.kind).discardSession(imported.location).catch(() => undefined);
      reservation.release();
    }
  }

  private memberOf(conversation: Conversation, participantId: string): ChatParticipant {
    const member = chatParticipants(conversation).find((item) => item.id === participantId);
    if (!member) throw new Error("Chat member was not found.");
    return member;
  }

  private currentSession(conversation: Conversation, member: ChatParticipant): ChatParticipantSession | undefined {
    return chatSessions(conversation).find((item) => item.participantId === member.id && item.sessionId.trim());
  }

  /** Its session from before its last switch, when it has had no turn since: that session as the switch read it, and the one it wrote as written. */
  private async keptSource(conversation: Conversation, member: ChatParticipant, session: ChatParticipantSession) {
    const restore = session.providerSwitchRestore;
    if (!restore) return undefined;
    const copy = await this.exportSession(conversation, member, session);
    if (!copy.ok || snapshotFingerprint(copy.snapshot) !== restore.copyFingerprint) return undefined;
    const source: SourceSession = { member: memberWithBinding(member, restore.binding), session: restore.session, restore };
    const exported = await this.exportSession(conversation, source.member, source.session, restore.inserts);
    if (!exported.ok || snapshotFingerprint(exported.snapshot) !== restore.fingerprint) return undefined;
    return { source, snapshot: exported.snapshot };
  }

  /** The session read for a move: without asking when it has no inserts (or only loaded tools), else each way the User can choose. */
  private async readSource(conversation: Conversation, source: SourceSession): Promise<{ ok: true; reading: SourceReading } | { ok: false; block: SessionTransferBlock }> {
    const dropped = await this.exportSession(conversation, source.member, source.session, "drop");
    if (!dropped.ok) return dropped;
    const inserts = dropped.inserts;
    if (!inserts) return { ok: true, reading: { auto: { snapshot: dropped.snapshot, mode: "drop" } } };
    const asText = await this.exportSession(conversation, source.member, source.session, "text");
    if (!asText.ok) return asText;
    if (!insertsNeedChoice(inserts)) return { ok: true, reading: { auto: { snapshot: asText.snapshot, mode: "text", inserts } } };
    return { ok: true, reading: { choice: { inserts, byMode: { drop: dropped.snapshot, text: asText.snapshot } } } };
  }

  /** Where a session of the member's current binding is, for removing it. */
  private async locationOf(conversation: Conversation, member: ChatParticipant, session: ChatParticipantSession): Promise<TranscriptLocation> {
    const place = this.placeOf(conversation, member);
    return { sessionId: session.sessionId, cwd: place.cwd, extraCwds: place.extraCwds, env: await this.runEnvOf(member) };
  }

  /** The environment the member's own turns run in (command.ts over its Settings → Environment): its CLI and its records are where its turns find them. */
  private async runEnvOf(member: ChatParticipant): Promise<NodeJS.ProcessEnv> {
    await ensureLoginShellEnvPrimed();
    return commandEnvironment((await this.chat.agentEnvironment.agentEnvironmentForParticipant(member, member.model)).env);
  }

  private refuseStale(member: ChatParticipant, request: SwitchChatParticipantProviderRequest): void {
    if ((member.providerGeneration ?? 0) !== request.expectedGeneration) throw new Error(`@${member.handle} changed meanwhile. Open its model menu again.`);
  }

  private refuseSameBinding(member: ChatParticipant, target: ProviderSwitchTarget): void {
    if (member.kind === target.kind && (member.hostId ?? "") === (target.hostId ?? "")) throw new Error(`@${member.handle} already runs on this provider: choose the model only.`);
  }

  /** Busy: its turn runs (or waits on a card), it compacts, restarts, moves, or its CLI runs background work. */
  private busyText(conversation: Conversation, member: ChatParticipant): string | undefined {
    const label = `@${member.handle}`;
    if (this.chat.members.memberAnswersNow(conversation, member.id) || this.chat.memberRestart.memberRestartsInFlight.has(`${conversation.id}:${member.id}`)
      || this.chat.memberMoves.memberMoveGate(conversation.id, member.id)) {
      return `${label} is busy. Switch its provider when it is done.`;
    }
    if ((this.chat.backgroundTasks.memberBackgroundTasks.get(conversation.id)?.get(member.id)?.tasks.length ?? 0) > 0) {
      return `${label} has background tasks running. Switch its provider when they are done.`;
    }
    return undefined;
  }

  private refuseBusy(conversation: Conversation, member: ChatParticipant): void {
    const busy = this.busyText(conversation, member);
    if (busy) throw new Error(busy);
  }

  /** v1 switches a member whose session is on this computer; one on a machine or in the cloud is switched there (not yet). */
  private elsewhereBlock(member: ChatParticipant): SessionTransferBlock | undefined {
    return this.chat.host.runsHere(member) && member.remoteExecution !== "remote" && !this.chat.host.machineRuntime
      ? undefined : { code: "elsewhere" };
  }

  private placeOf(conversation: Conversation, member: ChatParticipant): SessionPlace {
    const chatFolder = chatFolderPath(userDataPath(), conversation.id);
    const cwd = runPathForParticipant(conversation, member, chatFolder, chatAgentModeForKind(member.kind, member.agentMode), normalizeChatAgentPermissions(member.permissions));
    const extraCwds = [conversation.repoPath, chatFolder].filter((item): item is string => Boolean(item) && item !== cwd);
    return { cwd, extraCwds };
  }

  /** A member's session read from its CLI's record, with its inserts as `inserts` says. */
  private async exportSession(
    conversation: Conversation,
    member: ChatParticipant,
    session: Pick<ChatParticipantSession, "sessionId" | "participantKind">,
    inserts?: SessionInsertsMode
  ) {
    const sessionMember = { ...member, kind: session.participantKind ?? member.kind };
    const place = this.placeOf(conversation, sessionMember);
    const env = await this.runEnvOf(sessionMember);
    const exported = await this.adapterFor(sessionMember.kind).exportSession({
      sessionId: session.sessionId, cwd: place.cwd, extraCwds: place.extraCwds, env, cliVersion: await this.cliVersion(sessionMember.kind),
      ...(inserts ? { inserts } : {})
    }).catch((error: unknown) => ({ ok: false as const, block: { code: "unreadable" as const, detail: error instanceof Error ? error.message : String(error) } }));
    if (!exported.ok) return exported;
    if (exported.unknownKinds) this.tellUnknownRecords(sessionMember.kind, exported.unknownKinds);
    // Reasoning is bound to the backend that wrote it: through an added
    // provider, that one (Z.ai's GLM), not the CLI's own.
    const items = exported.snapshot.items.map((item) => item.type === "reasoning" && member.hostId ? { ...item, hostId: member.hostId } : item);
    return {
      ok: true as const,
      snapshot: { ...exported.snapshot, source: { ...exported.snapshot.source, ...(member.hostId ? { hostId: member.hostId } : {}) }, items },
      ...(exported.inserts ? { inserts: exported.inserts } : {})
    };
  }

  /** After the reading that met them: telling neither holds up nor fails the menu or the switch. */
  private tellUnknownRecords(cli: ChatProviderKind, kinds: readonly SessionUnknownKind[]): void {
    setImmediate(() => {
      try {
        this.onUnknownRecords?.(cli, kinds);
      } catch {
        // A usage signal is not the switch's concern.
      }
    });
  }

  private async verdictFor(member: ChatParticipant, snapshot: SessionSnapshot | undefined, target: ProviderSwitchTarget, fresh = false): Promise<ProviderSwitchVerdict> {
    const moves = snapshot !== undefined && snapshot.items.length > 0;
    if (moves && !importSupported(target.kind, target.hostId)) return { available: false, reason: "target-unsupported", neededTokens: 0 };
    if (moves && await this.formatChanged(member, target, fresh)) return { available: false, reason: "format-changed", neededTokens: 0 };
    return this.sizeVerdict(member, snapshot, target);
  }

  /** Whether the target CLI's own newest records show a format other than the one the app writes (decisions-for-review.md item 6). A failed check
   *  says nothing changed, the switch itself (`fresh`) reads again, and a change seen is not kept (a file mid-write must not close the move for long). */
  private formatChanged(member: ChatParticipant, target: ProviderSwitchTarget, fresh: boolean): Promise<boolean> {
    const key = `${target.kind}:${target.hostId ?? ""}:${member.id}`;
    const known = this.formatChecks.get(key);
    if (!fresh && known && known.until > Date.now()) return known.changed;
    const changed = (async () => {
      const detail = await this.adapterFor(target.kind).formatChanged?.(await this.runEnvOf(await this.memberOnTarget(member, target)), await this.cliVersion(target.kind));
      if (detail) void this.deps.debugLogs.write("chat.provider-switch.format-changed", { to: target.kind, detail });
      return Boolean(detail);
    })().catch(() => false);
    this.formatChecks.set(key, { until: Date.now() + FORMAT_CHECK_MS, changed });
    void changed.then((seen) => seen && this.formatChecks.get(key)?.changed === changed && this.formatChecks.delete(key));
    return changed;
  }

  /** A move back to the session from before the last switch: nothing is imported, so only another model's size matters. */
  private async restoreVerdict(member: ChatParticipant, snapshot: SessionSnapshot, restore: ChatProviderSwitchRestore, target: ProviderSwitchTarget): Promise<ProviderSwitchVerdict> {
    if ((target.model.trim() || undefined) === restore.binding.model) {
      return { available: true, neededTokens: providerSwitchTokenEstimate(measureForTarget(snapshot, target), target.kind) };
    }
    return this.sizeVerdict(member, snapshot, target);
  }

  /** Whether the session fits the target model below the point its CLI compacts on its own. */
  private async sizeVerdict(member: ChatParticipant, snapshot: SessionSnapshot | undefined, target: ProviderSwitchTarget): Promise<ProviderSwitchVerdict> {
    const targetMember = await this.memberOnTarget(member, target).catch(() => undefined);
    if (!targetMember) return { available: false, reason: "limit-unknown", neededTokens: 0 };
    const host = await this.hostOf(target.hostId);
    const env = await this.runEnvOf(targetMember);
    const limits = await providerSwitchTargetLimits({ ...target, model: targetMember.model ?? target.model }, host, env);
    const moved = snapshot ?? { format: "accord-session-snapshot/v1", source: { kind: member.kind, sessionId: "" }, items: [] };
    return providerSwitchVerdict(measureForTarget(moved, target), target.kind, limits);
  }

  private async verifyImport(expected: SessionSnapshot, location: TranscriptLocation, kind: ChatProviderKind, label: string): Promise<void> {
    const readBack = await this.adapterFor(kind).exportSession(location);
    if (!readBack.ok) throw new Error(`Could not switch ${label}: the new session could not be read back (${readBack.block.code}).`);
    const mismatch = compareSnapshots(expected, readBack.snapshot, importDifferences(kind));
    if (mismatch) {
      void this.deps.debugLogs.write("chat.provider-switch.mismatch", { kind, index: mismatch.index, what: mismatch.what });
      throw new Error(`Could not switch ${label}: the new session did not match the old one (item ${mismatch.index + 1}). Nothing was changed.`);
    }
  }

  private async hostOf(hostId: string | undefined): Promise<CliProviderHost | undefined> {
    if (!hostId) return undefined;
    const settings = this.deps.settings as Partial<{ getCliProviderHostSecret(id: string): Promise<{ host: CliProviderHost } | undefined> }>;
    return (await settings.getCliProviderHostSecret?.call(this.deps.settings, hostId))?.host;
  }

  /** The member as it would be on the target: provider, model and the settings of its own that the target has (never wider). */
  private async memberOnTarget(member: ChatParticipant, target: ProviderSwitchTarget): Promise<ChatParticipant> {
    const host = await this.hostOf(target.hostId);
    if (target.hostId && (!host || host.cli !== target.kind)) throw new Error("That provider is no longer in Settings.");
    const { hostId: _hostId, hostLabel: _hostLabel, hostVendor: _hostVendor, ...rest } = member;
    return {
      ...rest,
      kind: target.kind,
      ...(host ? { hostId: host.id, hostLabel: host.label, hostVendor: host.vendor } : {}),
      model: target.model.trim() || undefined,
      reasoningEffort: normalizeChatReasoningEffort(target.reasoningEffort, target.kind),
      agentMode: chatAgentModeForKind(target.kind, member.agentMode),
      permissions: permissionsForKind(member.permissions, target.kind)
    };
  }

  private async cliVersion(kind: ChatProviderKind): Promise<string | undefined> {
    const runner = this.deps.cliRunner as Partial<Pick<CliAgentRunner, "detectAgentKinds">>;
    const health = await runner.detectAgentKinds?.call(this.deps.cliRunner, [kind]).catch(() => []);
    return bareCliVersion(health?.find((item) => item.kind === kind)?.version);
  }

  private blockText(block: SessionTransferBlock): string {
    return (providerSwitchReasonText({ reason: block.code, neededTokens: 0 }) ?? block.code).replace(/^./, (first) => first.toLowerCase());
  }

  /** One save: the member on the target, its new session, its old provider kept for its earlier replies, and the chat's line.
   *  The chat is read as saved at that moment (withSavedChat): what changed in it during the import stays. */
  private async commit(
    read: Conversation,
    change: { member: ChatParticipant; targetMember: ChatParticipant; oldSession?: ChatParticipantSession },
    request: SwitchChatParticipantProviderRequest,
    moved: MovedSession | undefined
  ): Promise<Conversation> {
    const { member, targetMember } = change;
    // The record the next turn goes on from: of the session that moved (its own, or the one from before the last switch).
    const oldSession = moved?.source.session ?? change.oldSession;
    const freshSession = await this.chat.memberSessions.newSessionForParticipant(targetMember);
    const conversation: Conversation = { ...read, messages: [], metadata: {} };
    return this.chat.store.withSavedChat(conversation, async () => {
      const current = this.memberOf(conversation, member.id);
      this.refuseStale(current, request);
      const now = new Date().toISOString();
      const updated: ChatParticipant = {
        ...targetMember,
        providerGeneration: (current.providerGeneration ?? 0) + 1,
        providerHistory: [...(current.providerHistory ?? []), spanOf(current, now)]
      };
      if (!updated.model) delete updated.model;
      if (!updated.reasoningEffort) delete updated.reasoningEffort;
      // The session's provider: the one before the last switch when that session is what moved.
      const from = moved?.source.restore ? memberWithBinding(current, moved.source.restore.binding) : current;
      const session: ChatParticipantSession = moved
        ? {
            ...freshSession,
            ...paperToolNamesOf(oldSession),
            sessionId: moved.newSessionId,
            // The session holds the chat as far as the old one had it, and
            // the skill workflow it ran: its next turn goes on from there.
            ...(oldSession?.lastSyncedMessageId ? { lastSyncedMessageId: oldSession.lastSyncedMessageId } : {}),
            ...(oldSession?.activeSkillMentions?.length ? { activeSkillMentions: oldSession.activeSkillMentions } : {}),
            importIntroPending: true,
            providerSwitchedFrom: {
              kind: from.kind, ...(from.hostLabel ? { hostLabel: from.hostLabel } : {}), ...(from.model ? { model: from.model } : {}), at: now,
              ...(moved.inserts ? { inserts: {
                mode: moved.mode, counts: moved.inserts.counts, ...(moved.mode === "text" && moved.inserts.approximate.length > 0 ? { approximate: moved.inserts.approximate } : {})
              } } : {})
            },
            // Until its first turn here, a move back goes on with the session it moved from.
            providerSwitchRestore: {
              session: withoutRestore(moved.source.session),
              binding: bindingOf(moved.source.member),
              fingerprint: moved.fingerprint,
              inserts: moved.mode,
              copyFingerprint: moved.copyFingerprint
            },
            updatedAt: now
          }
        : { ...freshSession, updatedAt: now };
      replaceMember(conversation, updated, session);
      const line = providerSwitchLine(current, updated, moved?.movedBytes ?? 0, moved?.inserts && { mode: moved.mode, from, summary: moved.inserts });
      conversation.messages.push(createChatMessage("system", line, undefined, { providerSwitch: { participantId: current.id } }));
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
      return conversation;
    });
  }

  /** One save: the member back on the provider it had before its last switch, with the session it had there, as it left it. */
  private async commitRestore(
    read: Conversation,
    member: ChatParticipant,
    restore: ChatProviderSwitchRestore,
    request: SwitchChatParticipantProviderRequest
  ): Promise<Conversation> {
    const conversation: Conversation = { ...read, messages: [], metadata: {} };
    return this.chat.store.withSavedChat(conversation, async () => {
      const current = this.memberOf(conversation, member.id);
      this.refuseStale(current, request);
      const now = new Date().toISOString();
      const model = request.target.model.trim() || restore.binding.model;
      const effort = normalizeChatReasoningEffort(request.target.reasoningEffort, restore.binding.kind) ?? restore.binding.reasoningEffort;
      const updated: ChatParticipant = {
        ...memberWithBinding(current, restore.binding),
        agentMode: chatAgentModeForKind(restore.binding.kind, current.agentMode),
        permissions: restoredPermissions(current.permissions, restore.binding),
        providerGeneration: (current.providerGeneration ?? 0) + 1,
        providerHistory: [...(current.providerHistory ?? []), spanOf(current, now)]
      };
      if (model) updated.model = model;
      else delete updated.model;
      if (effort) updated.reasoningEffort = effort;
      else delete updated.reasoningEffort;
      if (!updated.permissions) delete updated.permissions;
      // Newer than the copy's record: a save merged with it keeps this one.
      const copy = chatSessions(conversation).find((item) => item.participantId === member.id);
      const updatedAt = new Date(Math.max(Date.parse(now), Date.parse(copy?.updatedAt ?? "") + 1 || 0)).toISOString();
      replaceMember(conversation, updated, { ...withoutRestore(restore.session), updatedAt });
      conversation.messages.push(createChatMessage("system", providerRestoreLine(current, updated), undefined, { providerSwitch: { participantId: current.id } }));
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
      return conversation;
    });
  }
}

/** The member's binding until now, kept so its earlier replies keep the provider that wrote them. */
function spanOf(member: ChatParticipant, until: string): ChatParticipantProviderSpan {
  return {
    kind: member.kind,
    ...(member.hostId ? { hostId: member.hostId } : {}),
    ...(member.hostLabel ? { hostLabel: member.hostLabel } : {}),
    ...(member.hostVendor ? { hostVendor: member.hostVendor } : {}),
    ...(member.model ? { model: member.model } : {}),
    until
  };
}

/** The member and its session in the chat's record; what its old session reported (context use, tools) goes. */
function replaceMember(conversation: Conversation, updated: ChatParticipant, session: ChatParticipantSession): void {
  const usage = { ...(conversation.metadata.agentContextUsageByParticipant as Record<string, unknown> | undefined) };
  delete usage[updated.id];
  const surfaces = { ...(conversation.metadata.agentToolSurfaceByParticipant as Record<string, unknown> | undefined) };
  delete surfaces[updated.id];
  conversation.metadata = {
    ...conversation.metadata,
    participants: chatParticipants(conversation).map((item) => (item.id === updated.id ? updated : item)),
    participantSessions: [...chatSessions(conversation).filter((item) => item.participantId !== updated.id), session],
    agentContextUsageByParticipant: usage as typeof conversation.metadata.agentContextUsageByParticipant,
    agentToolSurfaceByParticipant: surfaces as typeof conversation.metadata.agentToolSurfaceByParticipant
  };
}

/** Back on its provider: its access as set now, with the settings only that provider has as they were. */
function restoredPermissions(current: ChatAgentPermissions | undefined, binding: ChatProviderSwitchRestore["binding"]): ChatAgentPermissions | undefined {
  if (!current) return binding.permissions;
  const next: ChatAgentPermissions = { ...current, ...permissionsForKind(current, binding.kind) };
  if (binding.permissions?.providerNative) next.providerNative = binding.permissions.providerNative;
  if (binding.permissions?.codexPlanMode) next.codexPlanMode = binding.permissions.codexPlanMode;
  return next;
}

/** Its binding as kept for a move back: provider, model, and the settings only that provider has. */
function bindingOf(member: ChatParticipant): ChatProviderSwitchRestore["binding"] {
  const binding: ChatProviderSwitchRestore["binding"] = { kind: member.kind };
  if (member.hostId) binding.hostId = member.hostId;
  if (member.hostLabel) binding.hostLabel = member.hostLabel;
  if (member.hostVendor) binding.hostVendor = member.hostVendor;
  if (member.model) binding.model = member.model;
  if (member.reasoningEffort) binding.reasoningEffort = member.reasoningEffort;
  if (member.agentMode) binding.agentMode = member.agentMode;
  if (member.permissions) binding.permissions = member.permissions;
  return binding;
}

/** The member as it was bound then (the kept binding replaces its provider fields whole). */
function memberWithBinding(member: ChatParticipant, binding: ChatProviderSwitchRestore["binding"]): ChatParticipant {
  const { hostId: _hostId, hostLabel: _hostLabel, hostVendor: _hostVendor, model: _model, reasoningEffort: _effort, ...rest } = member;
  return { ...rest, ...binding };
}

function withoutRestore(session: ChatParticipantSession): ChatParticipantSession {
  const { providerSwitchRestore: _restore, ...rest } = session;
  return rest;
}

function isRestoreTarget(restore: ChatProviderSwitchRestore, target: ProviderSwitchTarget): boolean {
  return restore.binding.kind === target.kind && (restore.binding.hostId ?? "") === (target.hostId ?? "");
}

/** The size of what the target is given, its pictures' in pixels too. */
function measureForTarget(snapshot: SessionSnapshot, target: ProviderSwitchTarget): SessionSnapshotMeasure {
  return measureSnapshot(snapshotForTarget(snapshot, target.kind, target.hostId), imageHeadDimensions);
}

/** The session as the User chose to move it: a choice made on other inserts than it holds now is refused. */
function chosenReading(
  reading: SourceReading,
  request: SwitchChatParticipantProviderRequest,
  label: string
): { snapshot: SessionSnapshot; mode: SessionInsertsMode; inserts?: SessionInsertsSummary } {
  if (reading.auto) return reading.auto;
  const choice = reading.choice!;
  if (!request.inserts) throw new Error(`Could not switch ${label}: choose what happens to the parts its CLI keeps in its own form. Open its model menu again.`);
  if (request.inserts.fingerprint !== choice.inserts.fingerprint) throw new Error(`Could not switch ${label}: its session changed while you chose. Open its model menu again.`);
  const snapshot = choice.byMode[request.inserts.mode];
  if (!snapshot) throw new Error(`Could not switch ${label}: choose what happens to the parts its CLI keeps in its own form. Open its model menu again.`);
  return { snapshot, mode: request.inserts.mode, inserts: choice.inserts };
}

/** Settings only one provider has go when the member leaves it: Claude Code's
 *  own tool rules (providerNative), Codex's Plan mode. */
function permissionsForKind(permissions: ChatAgentPermissions | undefined, kind: ChatProviderKind): ChatAgentPermissions | undefined {
  if (!permissions) return permissions;
  const next: ChatAgentPermissions = { ...permissions };
  if (kind !== "claude-code") delete next.providerNative;
  if (kind !== "codex-cli") delete next.codexPlanMode;
  return next;
}

function bindingName(member: Pick<ChatParticipant, "kind" | "hostLabel" | "model">): string {
  const provider = member.hostLabel ?? cliProviderMetadata(member.kind).label;
  return member.model ? `${provider} (${member.model})` : provider;
}

/** The chat's line for a switch: "@x: Claude Code (opus) → Codex (gpt-6.3-astra), moved ~12k tokens, 13 Claude Code parts as text". */
export function providerSwitchLine(
  before: ChatParticipant,
  after: ChatParticipant,
  movedBytes: number,
  inserts?: { mode: SessionInsertsMode; from: Pick<ChatParticipant, "kind" | "hostLabel">; summary: SessionInsertsSummary }
): string {
  const moved = movedBytes > 0 ? `, moved ${movedTokensText(movedBytes)}` : ", no session yet";
  const total = inserts ? insertsTotal(inserts.summary.counts) : 0;
  const parts = inserts
    ? `, ${total} ${inserts.from.hostLabel ?? cliProviderMetadata(inserts.from.kind).label} ${total === 1 ? "part" : "parts"} ${inserts.mode === "text" ? "as text" : "left out"}`
    : "";
  return `@${after.handle}: ${bindingName(before)} → ${bindingName(after)}${moved}${parts}`;
}

/** The chat's line for a move back: "@x: Codex (gpt-5.5) → Claude Code (opus), back to its Claude Code session from before the move". */
export function providerRestoreLine(before: ChatParticipant, after: ChatParticipant): string {
  return `@${after.handle}: ${bindingName(before)} → ${bindingName(after)}, back to its ${after.hostLabel ?? cliProviderMetadata(after.kind).label} session from before the move`;
}
