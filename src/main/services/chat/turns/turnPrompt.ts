import { chatViewFor, isMainSessionParticipant } from "../../../../shared/mainSession";
import { choicesClosedByMessage } from "../../chatChoiceExpiry";
import type {
  ChatAgentMode, ChatAgentPermissions, ChatMessage, ChatParticipant, ChatParticipantSession, ChatSkillMention, Conversation
} from "../../../../shared/types";
import { chatSkillMentions } from "../choices/mentions";
import { INSTRUCTIONS_ACCESS_RESTATE } from "../constants";
import { isAdministratorSession } from "../members/identity";
import { memoryIndexKey } from "../members/roleRuntime";
import {
  ANTIGRAVITY_READ_ONLY_NOTE, antigravityAccessLines, antigravityPrintMode, antigravityReadOnly, appNotesBlock, chatAssistantPermissionPolicy,
  combinedRequestsNote, compactedSkillRestatePromptSection, compactionAccessLines, handleWritingLines,
  hasSelectedSkillTerminalStatus, initialAutoTitlePromptSection, newMessageNonce, notAsCliCommand, participantPermissionPolicy,
  participantRepositoryLine, repoFileMentionsPromptSection, scheduledTaskAccessLines, environmentAccessLines,
  skillMentionsPromptSection, stagedWorkCompactionNote, triggerPromptText
} from "./promptSections";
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
  /** Post-compaction reminder for active selected skill(s). */
  skillRestateNote?: string;
}

/** Goes with a resume that brings the replies of the members it asked. */
const CONTINUATION_HANDLE_NOTE = "When you name these members in your reply, write their names without the @ (or in backticks): an @handle asks that member to run again.";

/** The text of a turn: what the member is told with the message. */
export class TurnPrompt {
  constructor(
    private readonly chat: Pick<ChatModules, "choiceExpiry" | "memberSessions" | "permissionRequests">,
    private readonly deps: Pick<ChatDependencies, "cliRunner">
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
    const combined = options.combinedTriggers ?? [];
    const triggerBlock = [triggerMessage, ...combined].map((message) => triggerPromptText(participant, message, nonce)).join("\n\n");
    const combinedNote = combined.length > 0 ? combinedRequestsNote(combined.length + 1) : "";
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
      appNotesBlock(nonce, [skillsBlock, mentionsBlock, unavailableImagesBlock, readOnlyNote, continuationNote, stagesNote, autoTitleBlock]),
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
        combinedRequests: combined.length,
        total: prompt.length
      }
    };
  }

  /** Takes compactions the member's live CLI process ran since last asked
   *  (Claude Code, Codex, Antigravity, Grok): any schedules access, memory
   *  index, and active selected-skill restatement on the next turn. */
  noteMemberCompactions(conversationId: string, participant: ChatParticipant): boolean {
    const runner = this.deps.cliRunner as {
      takeMemberCompactions?: (conversationId: string, participantId: string) => number;
      takeMemberClaudeCompactions?: (conversationId: string, participantId: string) => number;
    };
    const take = runner.takeMemberCompactions ?? (participant.kind === "claude-code" ? runner.takeMemberClaudeCompactions : undefined);
    const count = typeof take === "function" ? take.call(this.deps.cliRunner, conversationId, participant.id) : 0;
    if (count > 0) {
      const key = memoryIndexKey(conversationId, participant.id);
      this.chat.memberSessions.accessRestateDue.add(key);
      if (this.chat.memberSessions.memoryAccess?.()) this.chat.memberSessions.memoryIndexDue.add(key);
      this.chat.memberSessions.skillRestateDue.add(key);
    }
    return count > 0;
  }

  private resolveActiveSkills(key: string, session: ChatParticipantSession): ChatSkillMention[] {
    const live = this.chat.memberSessions.activeSkills.get(key);
    if (live !== undefined) return live;
    const hydrated = session.activeSkillMentions?.length ? [...session.activeSkillMentions] : [];
    if (hydrated.length > 0) this.chat.memberSessions.activeSkills.set(key, hydrated);
    return hydrated;
  }

  private syncSessionActiveSkills(key: string, session: ChatParticipantSession, skills: readonly ChatSkillMention[]): void {
    const next = [...skills];
    this.chat.memberSessions.activeSkills.set(key, next);
    if (next.length > 0) {
      session.activeSkillMentions = next;
    } else {
      delete session.activeSkillMentions;
      delete session.skillRestateAfterCompaction;
      this.chat.memberSessions.skillRestateDue.delete(key);
    }
  }

  /** Marks a member session as compacted (manual /compact or native
   *  auto-compaction) so the next turn restates access, memory index, and any
   *  active selected skills (persisted across restarts). */
  markSessionCompacted(
    conversationId: string,
    participantId: string,
    session: ChatParticipantSession,
    options?: { unconditionalMemoryIndex?: boolean }
  ): void {
    const key = memoryIndexKey(conversationId, participantId);
    if (options?.unconditionalMemoryIndex || this.chat.memberSessions.memoryAccess?.()) {
      this.chat.memberSessions.memoryIndexDue.add(key);
    }
    this.chat.memberSessions.accessRestateDue.add(key);
    if (session.instructionsAccessHash) session.instructionsAccessHash = INSTRUCTIONS_ACCESS_RESTATE;
    const active = this.resolveActiveSkills(key, session);
    this.syncSessionActiveSkills(key, session, active);
    if (active.length > 0) {
      this.chat.memberSessions.skillRestateDue.add(key);
      session.skillRestateAfterCompaction = true;
    }
  }

  /** Hydrates persisted post-compaction restatements (after a restart) prior
   *  to building a turn's memory notes and prompt. */
  prepareCompactionRestate(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    isResumingSession: boolean
  ): { restateKey: string; restateDue: boolean; skillRestateNote: string } {
    const restateKey = memoryIndexKey(conversation.id, participant.id);
    if (session.instructionsAccessHash === INSTRUCTIONS_ACCESS_RESTATE) {
      this.chat.memberSessions.accessRestateDue.add(restateKey);
      if (this.chat.memberSessions.memoryAccess?.()) this.chat.memberSessions.memoryIndexDue.add(restateKey);
    }
    const active = this.resolveActiveSkills(restateKey, session);
    if (session.skillRestateAfterCompaction && active.length > 0) {
      this.chat.memberSessions.skillRestateDue.add(restateKey);
    }
    const currentSkills = chatSkillMentions(triggerMessage);
    const skillRestateNote = isResumingSession && currentSkills.length === 0 && active.length > 0 &&
      this.chat.memberSessions.skillRestateDue.has(restateKey)
      ? compactedSkillRestatePromptSection(active, participant.kind)
      : "";
    return {
      restateKey,
      restateDue: isResumingSession && this.chat.memberSessions.accessRestateDue.has(restateKey),
      skillRestateNote
    };
  }

  /** Updates access-restate and active-skill-restate state at the end of a
   *  participant turn, preserving restatements across overlapping turns and
   *  failed turns that compacted. */
  finishTurnCompactionState(
    conversation: Conversation,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    access: ChatMemberAccess,
    state: {
      restateKey: string;
      told: boolean;
      promptDelivered: boolean;
      carriesCurrentAccess: boolean;
      carriedSkillRestate: boolean;
      replyContent?: string;
      completedCleanly: boolean;
    }
  ): void {
    const { restateKey, told, promptDelivered, carriesCurrentAccess, carriedSkillRestate, completedCleanly } = state;
    const compactedNow = this.noteMemberCompactions(conversation.id, participant);
    if (told && carriesCurrentAccess && !compactedNow) this.chat.memberSessions.accessRestateDue.delete(restateKey);
    if (this.chat.memberSessions.accessRestateDue.has(restateKey)) {
      if (told || session.instructionsAccessHash) session.instructionsAccessHash = INSTRUCTIONS_ACCESS_RESTATE;
    } else if (told) {
      session.instructionsAccessHash = this.chat.memberSessions.accessHash(conversation, participant, session, access);
    }

    const currentSkills = chatSkillMentions(triggerMessage);
    let active = this.resolveActiveSkills(restateKey, session);
    if ((told || promptDelivered) && currentSkills.length > 0) active = currentSkills;
    if (active.length === 0 || (completedCleanly && hasSelectedSkillTerminalStatus(state.replyContent ?? ""))) {
      this.syncSessionActiveSkills(restateKey, session, []);
      return;
    }
    this.syncSessionActiveSkills(restateKey, session, active);
    if (told && (carriedSkillRestate || currentSkills.length > 0) && !compactedNow) {
      this.chat.memberSessions.skillRestateDue.delete(restateKey);
    }
    if (this.chat.memberSessions.skillRestateDue.has(restateKey)) {
      session.skillRestateAfterCompaction = true;
    } else if (told && (carriedSkillRestate || currentSkills.length > 0)) {
      delete session.skillRestateAfterCompaction;
    }
  }

  /** Records active skill delivery or compaction when a turn throws before
   *  reaching `finishTurnCompactionState`; returns whether session changed. */
  noteThrownTurnCompaction(
    conversationId: string,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    triggerMessage: ChatMessage,
    promptDelivered: boolean
  ): boolean {
    const key = memoryIndexKey(conversationId, participant.id);
    const compacted = this.noteMemberCompactions(conversationId, participant);
    const currentSkills = chatSkillMentions(triggerMessage);
    const recordedSkill = promptDelivered && currentSkills.length > 0;
    if (recordedSkill) this.syncSessionActiveSkills(key, session, currentSkills);
    if (compacted) this.markSessionCompacted(conversationId, participant.id, session);
    return compacted || recordedSkill;
  }

  /** Updates active skill completion and compaction state after a self-resumed
   *  reply (e.g. Claude background task completion). */
  finishSelfResumedCompactionState(
    conversationId: string,
    participant: ChatParticipant,
    session: ChatParticipantSession,
    replyContent: string,
    completedCleanly: boolean
  ): void {
    const key = memoryIndexKey(conversationId, participant.id);
    const compactedNow = this.noteMemberCompactions(conversationId, participant);
    const active = this.resolveActiveSkills(key, session);
    if (completedCleanly && active.length > 0 && hasSelectedSkillTerminalStatus(replyContent)) {
      this.syncSessionActiveSkills(key, session, []);
    } else if (active.length > 0 || session.activeSkillMentions?.length) {
      this.syncSessionActiveSkills(key, session, active);
    }
    if (compactedNow) this.markSessionCompacted(conversationId, participant.id, session);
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
