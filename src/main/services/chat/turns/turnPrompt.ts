import { chatViewFor, isMainSessionParticipant } from "../../../../shared/mainSession";
import { choicesClosedByMessage } from "../../chatChoiceExpiry";
import type {
  ChatAgentMode, ChatAgentPermissions, ChatMessage, ChatParticipant, ChatParticipantSession, ChatSkillMention, CliTranscriptMark, Conversation
} from "../../../../shared/types";
import { chatSkillMentions, chatSkillMentionsFromRaw } from "../choices/mentions";
import { INSTRUCTIONS_ACCESS_RESTATE } from "../constants";
import { ARCHIVE_STOP, isRequestWithdrawal } from "../requests/requestAnswers";
import { chatSessions, isAdministratorSession, upsertSession } from "../members/identity";
import { memoryIndexKey } from "../members/roleRuntime";
import {
  ANTIGRAVITY_READ_ONLY_NOTE, antigravityAccessLines, antigravityPrintMode, antigravityReadOnly, appNotesBlock, chatAssistantPermissionPolicy,
  compactedSkillRestatePromptSection, compactionAccessLines, handleWritingLines, isUsersOwnWords,
  initialAutoTitlePromptSection, newMessageNonce, notAsCliCommand, participantPermissionPolicy,
  participantRepositoryLine, repoFileMentionsPromptSection, scheduledTaskAccessLines, environmentAccessLines, browserAccessLines,
  selectedSkillEndStatus, skillMentionsPromptSection, stagedWorkCompactionNote, triggersPromptText
} from "./promptSections";
import { NOTHING_NEW_NOTE } from "./nothingNewTurns";
import { sentTime } from "./sentTime";
import type { ChatModules } from "../modules";
import type { ChatMemberAccess } from "../types";
import type { ChatDependencies } from "../dependencies";

interface ChatPromptSectionSizes {
  /** The session's instructions, given in the message (a session that must
   *  be told them again, Antigravity's first message). */
  staticEnvelope: number;
  /** The note that the member's access changed since it was told. */
  accessNote: number;
  identityNote: number;
  moveNote: number;
  promptContext: number;
  closedChoices: number;
  trigger: number;
  skills: number;
  mentions: number;
  unavailableImages: number;
  continuationNote: number;
  readOnlyNote: number;
  autoTitle: number;
  memory: number;
  /** Pictures given to the CLI as images (not counted in total). */
  images: number;
  /** Requests that went out with the trigger (TurnQueue takeCombinableTurns). */
  combinedRequests: number;
  total: number;
}

interface ChatPromptBuildOptions {
  includeRoleInstructions: boolean;
  /** This message's nonce (8 hex characters, new for every message): its
   *  app notes and every block of text someone other than User wrote carry
   *  it (buildPromptParts). The same for every variant of one turn's
   *  prompt, and for its unseen-chat block. */
  turnNonce?: string;
  agentMode: ChatAgentMode;
  permissions: ChatAgentPermissions;
  saveEnvironmentWithoutAsking?: boolean;
  /** ChatMemberAccess.browser. */
  browser?: boolean;
  promptContextBlock?: string;
  memoryIndexBlock?: string;
  moveNoteBlock?: string;
  identityNoteBlock?: string;
  /** Said when the member's access differs from what its session was told
   *  (accessChangedNote). */
  accessNote?: string;
  /** The message's pictures that could not be loaded, said in words. */
  unavailableImagesNote?: string;
  /** The message's pictures named for the attachment tools, for a CLI that
   *  takes no image input (Antigravity in print mode). */
  picturesNote?: string;
  /** The message's non-image attached files with their materialized paths on disk. */
  filesNote?: string;
  /** How many pictures go to the CLI as images (for the size log). */
  imageCount?: number;
  /** Requests from other members that waited for the member and go out with
   *  the trigger, in the order they were made. */
  combinedTriggers?: readonly ChatMessage[];
  /** Its tasks still In progress though its turns on them ended
   *  (ChatTasks.leftInWork). */
  taskReminderNote?: string;
  /** Answers User has picked in papers and not sent (unsentAnswersNote). */
  unsentAnswersNote?: string;
  /** Post-compaction reminder for active selected skill(s). */
  skillRestateNote?: string;
  /** The main session is told that this turn may end without a message (nothingNewTurns). */
  mayHaveNothingNew?: boolean;
}

/** Goes with a resume that brings the replies of the members it asked. */
const CONTINUATION_HANDLE_NOTE = "When you name these members in your reply, write their names without the @ (or in backticks): an @handle asks that member to run again.";

/** What a turn's message said, for when its CLI has it (TurnPrompt.saidInPrompt). */
export interface TurnSaid {
  restateKey: string;
  /** The count of its compactions when the turn started (prepareCompactionRestate). */
  compactionsAtStart: number;
  /** It said the member's access (in full, or its instructions with it). */
  carriesCurrentAccess: boolean;
  /** The skills it named (ids): its own `Selected skill:` lines, or the reminder of the session's and those waiting. */
  namedSkills?: readonly string[];
  /** Its list of notes went with this turn (its message or its launch). */
  carriedMemoryList: boolean;
}

/** Which skills a message names, to tell whether a reminder its CLI took is for the skills its session runs. */
const skillIds = (skills: readonly ChatSkillMention[]): string[] => skills.map((skill) => skill.skillId);

/** What the CLI runner tells of a member's compactions and its CLI's record (CliAgentRunner). */
type CompactionRunner = {
  takeMemberCompactions?: (conversationId: string, participantId: string) => number;
  takeMemberClaudeCompactions?: (conversationId: string, participantId: string) => number;
  hasMemberCompactions?: (conversationId: string, participantId: string) => boolean;
  memberRecordsMark?: (conversationId: string, participantId: string, saved?: CliTranscriptMark, fromEndOf?: string) => CliTranscriptMark | undefined;
};

/** The text of a turn: what the member is told with the message. */
export class TurnPrompt {
  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "appQuit" | "choiceExpiry" | "memberSessions" | "permissionRequests" | "store">,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs">
  ) {}

  buildPrompt(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    workspacePath: string,
    continuation: boolean,
    options: ChatPromptBuildOptions
  ): string {
    return this.buildPromptParts(conversation, participant, session, triggerMessage, workspacePath, continuation, options).prompt;
  }

  /**
   * What a member's CLI gets for one message. Everything said once lives in
   * the session's instructions (sessionInstructions), so an ordinary message
   * of User's is exactly what she typed, as in the dedicated CLI. Around it
   * only what happened since the member was last told: its instructions when
   * the session must be given them again, a change of its access, a note
   * about its session (a fork, a move, its memory), chat messages it has not
   * seen (as data), a choice card closed without an answer, and the
   * message's selected skills and files.
   */
  buildPromptParts(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    workspacePath: string,
    continuation: boolean,
    options: ChatPromptBuildOptions
  ): { prompt: string; sections: ChatPromptSectionSizes } {
    const canRequestPermissions = this.chat.permissionRequests.canRequestPermissionChanges(session);
    const nonce = options.turnNonce ?? newMessageNonce();
    const staticEnvelope = options.includeRoleInstructions
      ? [
          "AccordAgents session instructions (from now on they apply instead of any given earlier):",
          this.chat.memberSessions.sessionInstructions(conversation, participant, session, options, workspacePath)
        ].join("\n")
      : "";
    const accessNote = staticEnvelope ? "" : options.accessNote ?? "";
    const identityNote = options.identityNoteBlock ?? "";
    const moveNote = options.moveNoteBlock ?? "";
    const memoryIndexBlock = options.memoryIndexBlock ?? "";
    const promptContextBlock = options.promptContextBlock ?? "";
    const closedChoicesNote = this.closedChoicesPromptSection(conversation, participant, triggerMessage);
    const autoTitleBlock = initialAutoTitlePromptSection(conversation, participant, triggerMessage);
    const { text: triggerBlock, note: combinedNote } = triggersPromptText(participant, triggerMessage, options.combinedTriggers ?? [], nonce);
    // Any other message says it in its own marker (triggerPromptText).
    const sentNote = isUsersOwnWords(participant, triggerMessage) && sentTime(triggerMessage) ? `Sent ${sentTime(triggerMessage)}.` : "";
    const skillsBlock = skillMentionsPromptSection(triggerMessage, participant.kind) || options.skillRestateNote || "";
    const mentionsBlock = repoFileMentionsPromptSection(
      triggerMessage,
      participant.kind,
      options.agentMode,
      options.permissions,
      canRequestPermissions,
      isAdministratorSession(session)
    );
    const unavailableImagesBlock = [options.picturesNote ?? "", options.filesNote ?? "", options.unavailableImagesNote ?? ""].filter(Boolean).join("\n\n");
    // Resumed with the replies of the members it asked, a member tends to
    // name them by handle when it sums them up, and each @handle asks that
    // member to run again (seen in QA on 2026-11-22: four rounds of "Noted").
    // The rule is in its instructions; this one line goes with these
    // resumes only. In the sessions view a handle starts nobody
    // (handleWritingLines), so there is nothing to warn about.
    const continuationNote = continuation && chatViewFor(conversation.metadata) !== "sessions" ? CONTINUATION_HANDLE_NOTE : "";
    const stagesNote = stagedWorkCompactionNote(triggerMessage, participant, options.permissions);
    const nothingNewNote = options.mayHaveNothingNew ? NOTHING_NEW_NOTE : "";
    // Antigravity in print mode has no read-only sandbox of its own
    // (geminiExec): a read-only member is reminded with every message.
    // (Not when its access is said in this message already.)
    const readOnlyNote = antigravityPrintMode(participant) && !staticEnvelope && !accessNote && antigravityReadOnly(options.agentMode, options.permissions)
      ? ANTIGRAVITY_READ_ONLY_NOTE
      : "";

    // The app's notes first, then the chat it has not seen (as data), then
    // the message itself, then the app's notes on it and the memory notes.
    // Only User's own words stand outside a block carrying this message's
    // nonce: the app's notes are in APP blocks, and whatever someone else
    // wrote is in a block of its own (triggerPromptText, promptContextBlock),
    // so no text a member or a task wrote can pass for User's or the app's
    // (messageDeliveryInstructions). Members' long-term memory is their text:
    // titles any member may write. The title request and the memory notes go
    // after the message, so a new session's first message starts with what
    // User wrote: Codex and Claude Code name a session by it.
    const memoryBlock = memoryIndexBlock ? [`<<<MEMORY ${nonce}>>>`, memoryIndexBlock, `<<<END MEMORY ${nonce}>>>`].join("\n") : "";
    const orderedBlocks = [
      appNotesBlock(nonce, [identityNote, staticEnvelope, accessNote, moveNote]),
      promptContextBlock,
      appNotesBlock(nonce, [closedChoicesNote, options.taskReminderNote ?? "", combinedNote]),
      triggerBlock,
      appNotesBlock(nonce, [sentNote, options.unsentAnswersNote ?? "", skillsBlock, mentionsBlock, unavailableImagesBlock, readOnlyNote, continuationNote, stagesNote, nothingNewNote, autoTitleBlock]),
      memoryBlock
    ].filter(Boolean);
    const prompt = notAsCliCommand(orderedBlocks.join("\n\n"));

    return {
      prompt,
      sections: {
        staticEnvelope: staticEnvelope.length,
        accessNote: accessNote.length,
        identityNote: identityNote.length,
        moveNote: moveNote.length,
        promptContext: promptContextBlock.length,
        closedChoices: closedChoicesNote.length,
        trigger: triggerBlock.length,
        skills: skillsBlock.length,
        mentions: mentionsBlock.length,
        unavailableImages: unavailableImagesBlock.length,
        continuationNote: continuationNote.length,
        readOnlyNote: readOnlyNote.length,
        autoTitle: autoTitleBlock.length,
        memory: memoryIndexBlock.length,
        images: options.imageCount ?? 0,
        combinedRequests: options.combinedTriggers?.length ?? 0,
        total: prompt.length
      }
    };
  }

  /** When this device last heard each member's CLI compact (memoryIndexKey,
   *  ms), and how many times: a turn that started at a lower count was
   *  compacted under. */
  private readonly compactedAtMs = new Map<string, number>();
  private get compactionRunner(): CompactionRunner { return this.deps.cliRunner as CompactionRunner; }
  private readonly compactionCounts = new Map<string, number>();

  /** A compaction a member's live CLI reported (CliAgentRunner
   *  onMemberCompaction), saved on its session at once: what its next turn
   *  must say again outlives a restart before the turn it ran in ends. It is
   *  counted once, by the turn that takes it (noteMemberCompactions); one a
   *  turn took already is that turn's, so nothing is marked here. */
  async memberCompactionReported(conversationId: string, participantId: string): Promise<void> {
    const runner = this.compactionRunner;
    try {
      const conversation = await this.chat.store.requireChat(conversationId);
      await this.chat.store.withChatMutation(conversation, () => {
        const session = chatSessions(conversation).find((item) => item.participantId === participantId);
        if (!session || (typeof runner.hasMemberCompactions === "function" && !runner.hasMemberCompactions(conversationId, participantId))) return;
        // Its updatedAt stays: a copy read before this compaction and saved
        // later keeps its marks by its compactedAt (mergeStoredChatMetadata),
        // and a running turn's end save is not outranked by this one.
        this.markCompactionDue(memoryIndexKey(conversationId, participantId), session, Date.now());
        // How far its CLI's record was read, with the compactions read there: after a restart none is counted twice.
        const mark = runner.memberRecordsMark?.(conversationId, participantId);
        if (mark) session.transcriptMark = mark;
        upsertSession(conversation, session);
        this.chat.store.queueSnapshot(conversation);
      });
    } catch (error) {
      void this.deps.debugLogs.write("chat.compaction.reported-save-failed", {
        conversationId, participantId, message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /** Takes the compactions the member's live CLI process reported since last
   *  asked (Claude Code, Codex, Antigravity, Grok), each once; any marks the
   *  session compacted. What its CLI recorded since it was last read is read
   *  first (Antigravity's transcript: by its process, else from the session's
   *  mark after a restart, or from its end for a session with none), and the mark saved with the compactions it holds. */
  noteMemberCompactions(conversationId: string, participant: ChatParticipant, session: ChatParticipantSession, at?: number): boolean {
    const runner = this.compactionRunner;
    const saved = session.transcriptMark?.sessionId === session.sessionId ? session.transcriptMark : undefined;
    const fromEndOf = !saved && participant.kind === "gemini-cli" && !antigravityPrintMode(participant) ? session.sessionId?.trim() || undefined : undefined;
    const mark = runner.memberRecordsMark?.(conversationId, participant.id, saved, fromEndOf);
    const take = runner.takeMemberCompactions ?? (participant.kind === "claude-code" ? runner.takeMemberClaudeCompactions : undefined);
    const count = typeof take === "function" ? take.call(runner, conversationId, participant.id) : 0;
    if (count > 0) this.markSessionCompacted(conversationId, participant.id, session, at);
    if (mark) session.transcriptMark = mark;
    return count > 0;
  }

  /** Before a command its CLI may compact in (a turn's message, `/compact`): the compactions reported since are taken,
   *  and a session with no mark saved yet (Antigravity's, read from its transcript's end) gets it saved now, so one its
   *  CLI records before a restart is read from there after it, not lost (with a mark saved, a restart reads on from
   *  that). Only the mark, with what this device holds due, on the stored session: nothing the turn has not done yet is
   *  saved, and its updatedAt stays (the turn's end save is not outranked). Settles once it is written. */
  async noteCompactionsBeforeCommand(conversation: Conversation, participant: ChatParticipant, session: ChatParticipantSession): Promise<void> {
    const had = session.transcriptMark?.sessionId === session.sessionId;
    this.noteMemberCompactions(conversation.id, participant, session);
    const mark = session.transcriptMark;
    if (had || mark?.sessionId !== session.sessionId) return;
    try {
      const stored = await this.chat.store.requireChat(conversation.id);
      await this.chat.store.withChatMutation(stored, () => {
        const saved = chatSessions(stored).find((item) => item.participantId === participant.id);
        if (saved?.sessionId !== mark.sessionId || saved.transcriptMark?.sessionId === mark.sessionId) return;
        saved.transcriptMark = mark;
        this.restateMarks(memoryIndexKey(conversation.id, participant.id), saved);
        upsertSession(stored, saved);
        this.chat.store.queueSnapshot(stored);
      });
      await this.chat.store.waitForQueuedSave(conversation.id);
    } catch (error) {
      void this.deps.debugLogs.write("chat.compaction.mark-save-failed", {
        conversationId: conversation.id, participantId: participant.id, message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /** Whether its CLI compacted since a turn started (`since`: the count of
   *  compactions then), its unreported compactions taken. */
  private compactedSince(conversationId: string, participant: ChatParticipant, session: ChatParticipantSession, since: number): boolean {
    const reported = this.noteMemberCompactions(conversationId, participant, session);
    return reported || (this.compactionCounts.get(memoryIndexKey(conversationId, participant.id)) ?? 0) > since;
  }

  /** The skills its session runs: this device's record, else the session's
   *  (validated), each only for the session they ran in. */
  private resolveActiveSkills(key: string, session: ChatParticipantSession): ChatSkillMention[] {
    const live = this.chat.memberSessions.activeSkills.get(key);
    if (live && (!live.executionSessionId || !session.executionSessionId || live.executionSessionId === session.executionSessionId)) return live.skills;
    const hydrated = chatSkillMentionsFromRaw(session.activeSkillMentions);
    this.chat.memberSessions.activeSkills.set(key, { executionSessionId: session.executionSessionId, skills: hydrated });
    if (hydrated.length === 0) this.syncSessionActiveSkills(key, session, []);
    return hydrated;
  }

  private syncSessionActiveSkills(key: string, session: ChatParticipantSession, skills: readonly ChatSkillMention[], since?: number): void {
    const next = [...skills];
    this.chat.memberSessions.activeSkills.set(key, { executionSessionId: session.executionSessionId, skills: next, ...(since ? { since } : {}) });
    if (next.length > 0) {
      session.activeSkillMentions = next;
    } else {
      delete session.activeSkillMentions;
      delete session.skillRestateAfterCompaction;
      this.chat.memberSessions.skillRestateDue.delete(key);
    }
  }

  /** Each turn's place in the order members' CLIs started on their messages
   *  (runId: place); a turn whose message never reached its CLI has none. */
  private readonly cliStartPlaces = new Map<string, number>();
  private cliStarts = 0;

  /** The turn's place (cliStartPlaces); `reached`: its CLI has its message,
   *  so one it reports no start for (a one-shot) takes its place now. */
  private cliStartPlace(runId: string, reached: boolean): number | undefined {
    if (!this.cliStartPlaces.has(runId) && reached) this.cliStartPlaces.set(runId, ++this.cliStarts);
    return this.cliStartPlaces.get(runId);
  }

  /** A turn changes the member's skills (sets, ends or replaces them) only
   *  if its CLI started on its message, no earlier than on the one that set
   *  them: the end of a /qa turn that ran on after the CLI started on /other
   *  leaves /other, and a message the CLI took first (Send now) leaves a
   *  /qa it started after it. */
  private mayChangeSkills(key: string, place: number | undefined): boolean {
    return place !== undefined && place >= (this.chat.memberSessions.activeSkills.get(key)?.since ?? 0);
  }

  /** Its CLI has its message and started on it (its reply began): what the message said is no longer due and the
   *  skills it selected are the session's from now (a compaction its CLI reports before the turn ends saves them),
   *  saved at once, so a restart or a failure before the turn ends says none of it again. */
  promptReachedCli(conversation: Conversation, participant: ChatParticipant, session: ChatParticipantSession, triggerMessage: ChatMessage, access: ChatMemberAccess, said: TurnSaid, runId: string): void {
    const key = memoryIndexKey(conversation.id, participant.id);
    const compactedNow = this.saidInPrompt(conversation, participant, session, access, said);
    const skills = chatSkillMentions(triggerMessage);
    const place = this.cliStartPlace(runId, true);
    const takesSkills = skills.length > 0 && this.mayChangeSkills(key, place);
    if (takesSkills) this.syncSessionActiveSkills(key, session, skills, place);
    this.skillsAhead.delete(runId); // begun on: runs now, or ran over by one begun on later
    this.skillsSaid(key, session, said, compactedNow);
    // Compacted before its CLI began on the skill's first message: the next one names it, as at the turn's end.
    if (takesSkills && compactedNow && this.skillUnnamedSinceCompaction(key)) this.chat.memberSessions.skillRestateDue.add(key);
    this.chat.memberSessions.saveTurnSession(conversation, session);
  }

  /** The compactions (compactionCounts) a message naming the member's skill (its line, or the reminder) covered: its
   *  CLI began on it with none counted since it was made. A turn ending after it names the skill again only for a
   *  compaction counted later (Send now: a message after the compaction said it while the turn compacted in ran on). */
  private readonly skillNamedThrough = new Map<string, number>();
  /** The access last said to each member's CLI (saidInPrompt): a copy saved later says it, not that it is due. */
  private readonly accessToldHash = new Map<string, string>();

  private skillUnnamedSinceCompaction(key: string): boolean {
    return (this.compactionCounts.get(key) ?? 0) > (this.skillNamedThrough.get(key) ?? -1);
  }

  /** A copy of the session saved mid-turn (MemberSessions.saveTurnSession) takes what this device holds due: a
   *  compaction reported before it is not saved over. */
  dueMarksInto(conversationId: string, session: ChatParticipantSession): void {
    this.restateMarks(memoryIndexKey(conversationId, session.participantId), session);
  }

  /** Writes into this copy of the session what this device holds due for it
   *  (a copy read before a compaction lacks it, and would save over it). */
  private restateMarks(key: string, session: ChatParticipantSession): void {
    const sessions = this.chat.memberSessions;
    this.readMarks(key, session);
    const toldAccess = this.accessToldHash.get(key);
    if (sessions.accessRestateDue.has(key) && session.instructionsAccessHash) session.instructionsAccessHash = INSTRUCTIONS_ACCESS_RESTATE;
    else if (session.instructionsAccessHash === INSTRUCTIONS_ACCESS_RESTATE && toldAccess) session.instructionsAccessHash = toldAccess;
    if (sessions.memoryListDue.has(key)) session.memoryListDue = true;
    else delete session.memoryListDue;
    const skills = this.resolveActiveSkills(key, session);
    if (skills.length > 0) session.activeSkillMentions = [...skills];
    else delete session.activeSkillMentions;
    if (sessions.skillRestateDue.has(key) && skills.length > 0) session.skillRestateAfterCompaction = true;
    else delete session.skillRestateAfterCompaction;
    const compactedAt = this.compactedAtMs.get(key);
    if (compactedAt !== undefined && !(session.compactedAt && Date.parse(session.compactedAt) >= compactedAt)) {
      session.compactedAt = new Date(compactedAt).toISOString();
    }
  }

  /** Marks a member's session compacted (its CLI's own compaction, or
   *  /compact): its next turn says again what the summary may have lost.
   *  Its access always; its list of notes only where the list came in a
   *  message (the prompt fallback): launch instructions carry it past the
   *  CLI's compaction (docs/member-memory.md); the selected skill its
   *  workflow still runs, named in words. Kept on the session, for a restart. */
  markSessionCompacted(conversationId: string, participantId: string, session: ChatParticipantSession, at = Date.now()): void {
    const key = memoryIndexKey(conversationId, participantId);
    this.compactionCounts.set(key, (this.compactionCounts.get(key) ?? 0) + 1);
    this.markCompactionDue(key, session, at);
  }

  /** What a compaction makes due (markSessionCompacted), without counting
   *  it. `at` (ms): when it happened, no later than the figures heard after
   *  it (a /compact's start), which then count as the session's now. */
  private markCompactionDue(key: string, session: ChatParticipantSession, at: number): void {
    const sessions = this.chat.memberSessions;
    this.readMarks(key, session);
    this.compactedAtMs.set(key, at);
    sessions.accessRestateDue.add(key);
    // A new agy or Grok session its CLI has not named yet may have taken its instructions and list with its first
    // message (refused at session/new: AcpAgentProcess), which it reports only when it names the session.
    if (session.roleRuntime === "prompt-fallback" || (!session.sessionId?.trim() && (session.participantKind === "gemini-cli" || session.participantKind === "grok-cli"))) {
      sessions.memoryListDue.add(key);
      sessions.memoryIndexDue.add(key);
    }
    // The skill it runs, or one a message in its CLI selects that it has not begun on yet (it may run once it does).
    if (this.resolveActiveSkills(key, session).length > 0 || this.skillsWaiting(key, true).length > 0) sessions.skillRestateDue.add(key);
    this.restateMarks(key, session);
  }

  /** Before a turn's memory notes and prompt are built: the compactions
   *  reported since its last turn are taken (said in this one), and what a
   *  restart left due on the session is read back. */
  async prepareCompactionRestate(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    isResumingSession: boolean,
    runId: string
  ): Promise<{ restateKey: string; restateDue: boolean; skillRestateNote: string; compactionsAtStart: number; namedSkills?: readonly string[] }> {
    const restateKey = memoryIndexKey(conversation.id, participant.id);
    const sessions = this.chat.memberSessions;
    await this.noteCompactionsBeforeCommand(conversation, participant, session); // what a restart left due read first (readMarks)
    this.restateMarks(restateKey, session); // this copy says what this device holds (one read before a message said it, said)
    const compactionsAtStart = this.compactionCounts.get(restateKey) ?? 0;
    const active = this.resolveActiveSkills(restateKey, session);
    const selected = chatSkillMentions(triggerMessage);
    const ahead = this.skillsWaiting(restateKey).filter((skill) => !active.some((own) => own.skillId === skill.skillId));
    const skillRestateNote = isResumingSession && selected.length === 0 && active.length + ahead.length > 0 && sessions.skillRestateDue.has(restateKey)
      ? compactedSkillRestatePromptSection(active, participant.kind, ahead) : "";
    if (selected.length > 0) this.skillsAhead.set(runId, { key: restateKey, skills: selected });
    const namedSkills = selected.length > 0 ? skillIds(selected) : skillRestateNote ? skillIds([...active, ...ahead]) : undefined;
    return { restateKey, restateDue: isResumingSession && sessions.accessRestateDue.has(restateKey), skillRestateNote, compactionsAtStart, namedSkills };
  }

  /** Messages that select a skill (runId: member, skills), until their CLI begins on them or their turn ends. Which
   *  skill runs once its CLI begins on a message made meanwhile depends on the order it begins on them (its queue,
   *  Send now, one withdrawn), so that message's reminder names those too, as skills that may have started since. */
  private readonly skillsAhead = new Map<string, { key: string; skills: ChatSkillMention[] }>();

  /** A turn ended (before the next message is let through): what it selected no longer waits. */
  turnEnded(runId: string): void {
    this.skillsAhead.delete(runId);
  }

  /** The skills messages for the member select that its CLI has not begun on (skillsAhead), each once; `written`:
   *  only those whose message is in its CLI. */
  private skillsWaiting(key: string, written = false): ChatSkillMention[] {
    const waiting: ChatSkillMention[] = [];
    for (const [runId, item] of this.skillsAhead) {
      if (item.key !== key || (written && !this.chat.activeRuns.promptSentRunIds.has(runId))) continue;
      for (const skill of item.skills) if (!waiting.some((own) => own.skillId === skill.skillId)) waiting.push(skill);
    }
    return waiting;
  }

  /** What a restart left due on the member's session, read once: from then on this device's record is the member's,
   *  and every copy of its session saved takes it whole (restateMarks), what was said since included. */
  private readonly marksRead = new Set<string>();

  private readMarks(key: string, session: ChatParticipantSession): void {
    if (this.marksRead.has(key)) return;
    this.marksRead.add(key);
    const sessions = this.chat.memberSessions;
    if (session.instructionsAccessHash === INSTRUCTIONS_ACCESS_RESTATE) sessions.accessRestateDue.add(key);
    if (session.memoryListDue) {
      sessions.memoryListDue.add(key);
      sessions.memoryIndexDue.add(key);
    }
    if (session.skillRestateAfterCompaction && this.resolveActiveSkills(key, session).length > 0) sessions.skillRestateDue.add(key);
  }

  /** A session replaced (MemberSessions.clearReplacedSessionState): what the new one keeps due is read from it. */
  forgetMarks(key: string): void {
    for (const marks of [this.marksRead, this.accessToldHash, this.compactedAtMs, this.skillNamedThrough]) marks.delete(key);
  }

  /** What a message its CLI has said (its access, its list of notes) is no longer due, unless its CLI compacted after
   *  the message was made (finishTurnCompactionState, promptReachedCli). Returns whether it did. */
  private saidInPrompt(conversation: Conversation, participant: ChatParticipant, session: ChatParticipantSession, access: ChatMemberAccess, said: TurnSaid): boolean {
    const sessions = this.chat.memberSessions;
    const key = said.restateKey;
    const compactedNow = this.compactedSince(conversation.id, participant, session, said.compactionsAtStart);
    if (said.carriesCurrentAccess && !compactedNow) sessions.accessRestateDue.delete(key);
    if (!sessions.accessRestateDue.has(key)) {
      session.instructionsAccessHash = sessions.accessHash(conversation, participant, session, access);
      this.accessToldHash.set(key, session.instructionsAccessHash);
    }
    if (said.carriedMemoryList && !compactedNow) {
      sessions.memoryListDue.delete(key);
      sessions.memoryIndexDue.delete(key);
    }
    return compactedNow;
  }

  /** A message its CLI has said named every skill its session runs now (its own lines took their place, or its reminder
   *  named them, with those that may have started): their reminder is no longer due, unless its CLI compacted after the
   *  message was made. A reminder of skills another message replaced since leaves the due one of those. */
  private skillsSaid(key: string, session: ChatParticipantSession, said: TurnSaid, compactedNow: boolean): void {
    if (compactedNow || !said.namedSkills?.length || !this.resolveActiveSkills(key, session).every((skill) => said.namedSkills!.includes(skill.skillId))) return;
    this.chat.memberSessions.skillRestateDue.delete(key);
    this.skillNamedThrough.set(key, this.compactionCounts.get(key) ?? 0);
  }

  /** At a turn's end: what its message said and its CLI read is no longer
   *  due, unless its CLI compacted during the turn; the selected skill it ran
   *  ends with its reply's last status line or the User's Stop, and another
   *  selected skill takes its place. */
  finishTurnCompactionState(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    access: ChatMemberAccess,
    state: TurnSaid & {
      told: boolean;
      promptDelivered: boolean;
      /** Written to its CLI (not refused, not waiting in its queue): a Stop of it is a Stop of a turn its CLI received. */
      promptWritten: boolean;
      replyContent?: string;
      completedCleanly: boolean;
      signal?: AbortSignal;
      runId: string;
    }
  ): void {
    const { restateKey, told, promptDelivered, completedCleanly } = state;
    const sessions = this.chat.memberSessions;
    const compactedNow = told ? this.saidInPrompt(conversation, participant, session, access, state)
      : this.compactedSince(conversation.id, participant, session, state.compactionsAtStart);
    if (sessions.accessRestateDue.has(restateKey) && (told || session.instructionsAccessHash)) session.instructionsAccessHash = INSTRUCTIONS_ACCESS_RESTATE;

    const currentSkills = chatSkillMentions(triggerMessage);
    const active = this.resolveActiveSkills(restateKey, session);
    const stopped = (told || state.promptWritten) && this.stoppedByUser(state.signal, state.runId);
    const place = this.cliStartPlace(state.runId, told || promptDelivered || stopped);
    this.cliStartPlaces.delete(state.runId);
    // Skills of a message its CLI started on later (or its own never reached
    // it): this turn leaves them (a compaction in it still makes their reminder due).
    const unnamed = compactedNow && this.skillUnnamedSinceCompaction(restateKey);
    const takesSkills = (told || promptDelivered) && currentSkills.length > 0;
    const ended = stopped ||
      (completedCleanly && ["complete", "blocked"].includes(selectedSkillEndStatus(state.replyContent ?? "") ?? ""));
    if (!this.mayChangeSkills(restateKey, place)) {
      if (unnamed && active.length > 0) sessions.skillRestateDue.add(restateKey);
    } else if (ended || (!takesSkills && active.length === 0)) {
      this.syncSessionActiveSkills(restateKey, session, [], place);
    } else {
      this.syncSessionActiveSkills(restateKey, session, takesSkills ? currentSkills : active, takesSkills ? place : sessions.activeSkills.get(restateKey)?.since);
      // Its reminder (or the skill's own line) reached the CLI: that
      // compaction's reminder is said; the workflow goes on. Compacted during
      // the turn (its skill's first one too): the next turn names it again, unless a message after that did.
      if (unnamed) sessions.skillRestateDue.add(restateKey);
    }
    if (told) this.skillsSaid(restateKey, session, state, compactedNow);
    this.restateMarks(restateKey, session);
  }

  /** A turn that threw before its end (finishTurnCompactionState): a
   *  compaction meanwhile, the skill its message carried to the CLI, and the
   *  User's Stop are recorded. Returns whether the session changed (then
   *  saved as newer than any copy read before). */
  noteThrownTurnCompaction(
    conversationId: string,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    promptDelivered: boolean,
    signal: AbortSignal | undefined,
    runId: string,
    promptWritten = promptDelivered
  ): boolean {
    const key = memoryIndexKey(conversationId, participant.id);
    const stoppedByUser = promptWritten && this.stoppedByUser(signal, runId);
    const compacted = this.noteMemberCompactions(conversationId, participant, session);
    const currentSkills = chatSkillMentions(triggerMessage);
    const hadSkills = this.resolveActiveSkills(key, session).length > 0;
    const place = this.cliStartPlace(runId, promptDelivered || stoppedByUser);
    this.cliStartPlaces.delete(runId);
    const owns = this.mayChangeSkills(key, place);
    const recordedSkill = owns && !stoppedByUser && promptDelivered && currentSkills.length > 0;
    if (recordedSkill) this.syncSessionActiveSkills(key, session, currentSkills, place);
    else if (owns && stoppedByUser && hadSkills) this.syncSessionActiveSkills(key, session, [], place);
    // Compacted during the skill's first turn: the next turn names it again.
    if (compacted && recordedSkill) this.chat.memberSessions.skillRestateDue.add(key);
    const changed = compacted || recordedSkill || (owns && stoppedByUser && hadSkills);
    if (changed) {
      this.restateMarks(key, session);
      session.updatedAt = new Date(Math.max(Date.now(), Date.parse(session.updatedAt ?? "") + 1 || 0)).toISOString(); // newer than a save mid-turn
    }
    return changed;
  }

  /** The User stopped the turn (its Stop, or the member's): not Send now, a
   *  requester's withdrawal, the chat's archiving or her quit, after which
   *  the workflow goes on. Its callers count it only for a turn whose
   *  message reached the CLI: a stopped wait leaves the CLI's work as it was. */
  private stoppedByUser(signal: AbortSignal | undefined, runId: string): boolean {
    return Boolean(signal?.aborted) && !this.chat.activeRuns.sentNowRunIds.has(runId) && signal?.reason !== ARCHIVE_STOP &&
      !isRequestWithdrawal(signal?.reason) && !this.chat.appQuit.endsByQuit(runId);
  }

  /** A reply its CLI started on its own (a Claude background task done): a
   *  compaction in it is recorded. It belongs to no turn of a selected
   *  skill, so it neither ends nor replaces one. */
  finishSelfResumedCompactionState(conversationId: string, participant: ChatParticipant, session: ChatParticipantSession): void {
    this.noteMemberCompactions(conversationId, participant, session);
    this.restateMarks(memoryIndexKey(conversationId, participant.id), session);
  }

  participantDynamicHeader(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    options: ChatMemberAccess
  ): string {
    const canRequestPermissions = this.chat.permissionRequests.canRequestPermissionChanges(session);
    const collaboration = [
      ...handleWritingLines(conversation),
      "All work and communication with another provider goes through AccordAgents chat members. This also applies when a review skill gives shell commands to launch reviewers: pass its brief and review criteria to the member. Never start the other provider through a terminal, script, API or native subagent. Report an unavailable provider in the chat.",
      isMainSessionParticipant(conversation.metadata, participant.id)
        ? "For each reviewer or provider assignment User asked for in this chat (herself, or through a skill she ran), call `app_chat_delegate_task` with that provider so User can follow its task in the right sidebar."
        : "Use `app_chat_request_participants` for another member. In a chat with a main session, ask the main session to delegate each new provider assignment."
    ];
    if (isAdministratorSession(session)) {
      return [
        chatAssistantPermissionPolicy(participant.kind, options.agentMode, options.permissions, canRequestPermissions, antigravityPrintMode(participant)),
        ...compactionAccessLines(options.permissions),
        ...collaboration
      ].join("\n");
    }
    return [
      participantRepositoryLine(conversation, participant.kind, options.agentMode, options.permissions),
      participantPermissionPolicy(participant.kind, options.agentMode, options.permissions, canRequestPermissions, antigravityPrintMode(participant)),
      ...(participant.kind === "gemini-cli" ? antigravityAccessLines(conversation.repoPath, options.agentMode, options.permissions, antigravityPrintMode(participant)) : []),
      ...compactionAccessLines(options.permissions, isMainSessionParticipant(conversation.metadata, participant.id), participant.kind),
      ...scheduledTaskAccessLines(participant.kind, options.agentMode, options.permissions),
      ...environmentAccessLines(options.saveEnvironmentWithoutAsking === true),
      ...browserAccessLines(options.browser === true),
      ...collaboration
    ].filter(Boolean).join("\n");
  }

  /** What the member's turn on the User's message is told about its cards
   *  that message closed (the User, 2026-11-15): she wrote instead of
   *  choosing, so the card is no longer waiting above. */
  private closedChoicesPromptSection(conversation: Conversation, participant: ChatParticipant, triggerMessage: ChatMessage): string {
    const closedHere = this.chat.choiceExpiry.choiceClosedHere(conversation);
    // A card whose answer this device has heard of is closed by that answer,
    // never by her going on (sweepChoiceExpiry leaves it to the answer).
    const closed = choicesClosedByMessage(conversation.messages, participant.id, triggerMessage, (message) =>
      closedHere(message) && message.metadata?.serverCard?.state !== "answered" && !this.chat.choiceExpiry.choiceAnsweredHere(message.id));
    if (closed.length === 0) return "";
    return [
      closed.length === 1
        ? "Your earlier choice card was closed without an answer: User went on with her message below instead of picking one of its options."
        : "Your earlier choice cards were closed without an answer: User went on with her message below instead of picking one of their options.",
      ...closed.map((choice) => `- ${(choice.title || choice.question).replace(/\s+/g, " ").trim().slice(0, 200)}`),
      "Treat her message as User's answer or new direction. Do not say a card is waiting above; if you still need that decision, ask again."
    ].join("\n");
  }
}
