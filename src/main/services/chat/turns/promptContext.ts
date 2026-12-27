import type {
  ChatMessage, ChatParticipant, ChatPromptContextPointerAdvance, ChatPromptContextPointerEntry, Conversation
} from "../../../../shared/types";
import { cappedTaskReplyRecords } from "../requests/delegationGroups";
import { participantRequestReplyIdsFor } from "../requests/requestRecords";
import {
  inFlightPromptContextKey, isParticipantOwnPromptContextMessage, isPromptContextMessage, messagesOfOwnTurns, newestPostsReadThrough,
  normalizedPromptContextPointers, placedByServer, promptContextBlock, promptContextPointerAtOrAfter, promptContextPointerForScope,
  promptContextRecordsAfterPointer, recordsLeftBefore, selectPromptContextRecords
} from "./promptContextRecords";
import { newMessageNonce } from "./promptSections";
import { takenBackMessageIds } from "./takenBackMessages";
import type { MessageWriteGate } from "./types";
import type { ChatPromptContextScope } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

interface PreparedPromptContext {
  block: string;
  resumeFallbackBlock: string;
  pointerAdvance?: ChatPromptContextPointerAdvance;
}

interface InFlightPromptContext {
  runId: string;
  entry: ChatPromptContextPointerEntry;
}

/** Chat messages a member has not seen yet, sent with its turn once. */
export class PromptContext {
  /** Chat context already sent to a member by a turn that is still running.
   *  A message the member takes while it works (a Claude Code member, see
   *  reserveParticipantTurn) must not send that context to it a second time. */
  private readonly inFlightPromptContext = new Map<string, InFlightPromptContext[]>();
  /** Per member: settles when the latest dispatched message has
   *  been written to its CLI, so messages reach the CLI in the order sent. */
  private readonly messageWriteOrder = new Map<string, Promise<void>>();

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "cutMembers" | "store" | "serverTurns">,
    private readonly deps: Pick<ChatDependencies, "settings">
  ) {}

  async preparePromptContextForRun(
    conversation: Conversation,
    promptConversation: Conversation,
    participant: ChatParticipant,
    triggerMessage: ChatMessage,
    scope: ChatPromptContextScope,
    isResumingSession: boolean,
    runId?: string,
    /** Messages outside the scope the turn must read as well (the replies to
     *  the main session's tasks of one turn, resumed together), as untrusted
     *  context like the scope's own. */
    extraMessageIds?: readonly string[],
    /** The message's nonce (ChatPromptBuildOptions.turnNonce). */
    nonce: string = newMessageNonce(),
    /** Requests that go out with the trigger, given as requests, not as chat
     *  (TurnQueue takeCombinableTurns). */
    combinedMessageIds: readonly string[] = []
  ): Promise<PreparedPromptContext> {
    const settings = await this.deps.settings.getPublicSettings();
    const policy = scope.type === "thread"
      ? settings.chatPromptContext.thread
      : settings.chatPromptContext.timeline;
    let block = "";
    let resumeFallbackBlock = "";
    let pointerAdvance: ChatPromptContextPointerAdvance | undefined;
    await this.chat.store.withChatMutation(conversation, async () => {
      const pointers = normalizedPromptContextPointers(conversation.metadata.promptContextPointers);
      const participantPointers = pointers[participant.id] ?? {};
      const committed = placedByServer(promptContextPointerForScope(participantPointers, scope), conversation.messages);
      const inFlightKey = inFlightPromptContextKey(conversation.id, participant.id, scope);
      const inFlight = this.inFlightPromptContextFloor(inFlightKey);
      const pointer = inFlight && !promptContextPointerAtOrAfter(committed, inFlight) ? inFlight : committed;
      // Her queued messages as she saved them since the turn's copy was made (QueueEdits).
      const edited = new Map(conversation.messages.flatMap((message) => message.metadata?.editedAt ? [[message.id, message.content] as const] : []));
      const messages = promptConversation.messages.map((message) => edited.has(message.id) ? { ...message, content: edited.get(message.id)! } : message);
      const records = [...recordsLeftBefore(messages, pointer, conversation.messages, participant.id),
        ...promptContextRecordsAfterPointer(messages, scope, pointer, triggerMessage.id)];
      const ownTurns = new Set([...messagesOfOwnTurns(conversation.messages, participant.id, (runId) => this.chat.serverTurns.isOperationRun(runId)),
        ...this.chat.cutMembers.givenNext(conversation.id, participant.id)]);
      const takenBack = takenBackMessageIds([...promptConversation.messages, ...conversation.messages], participant.id);
      const renderCandidates = records.filter((record) => record.message.id !== triggerMessage.id &&
        !combinedMessageIds.includes(record.message.id) && !ownTurns.has(record.message.id) && !takenBack.has(record.message.id) && !record.message.metadata?.takenBack);
      const resumedRenderCandidates = isResumingSession
        ? renderCandidates.filter((record) => !isParticipantOwnPromptContextMessage(record.message, participant.id))
        : renderCandidates;
      // A running reply's posts are read but never passed: the pointer stops
      // before the reply unless a finished message after it is read too.
      // Nor does it stop at a message left to its own turn; one it passes is noted (leftIds).
      const advanceTo = [...records].reverse().find((record) => !record.interimPostsOnly &&
        (record.message.id === triggerMessage.id || !ownTurns.has(record.message.id)));
      const selection = selectPromptContextRecords(resumedRenderCandidates, policy);
      const fallbackSelection = resumedRenderCandidates === renderCandidates
        ? selection
        : selectPromptContextRecords(renderCandidates, policy);
      // The replies to the main session's tasks of one turn are read in a
      // block of their own, each and all of them cut to fit
      // (cappedTaskReplyRecords), the one in the scope's thread too.
      const extraIds = new Set(extraMessageIds ?? []);
      const outsideExtra = <T extends { message: ChatMessage }>(records: T[]): T[] =>
        extraIds.size > 0 ? records.filter((record) => !extraIds.has(record.message.id)) : records;
      // The replies to its own requests it reads whole: what their turns
      // wrote, without the steps.
      const ownReplyIds = participantRequestReplyIdsFor(promptConversation.messages, participant.id);
      block = promptContextBlock(scope, policy, outsideExtra(selection.included), selection.omittedCount, undefined, nonce, ownReplyIds);
      resumeFallbackBlock = promptContextBlock(
        scope,
        policy,
        outsideExtra(fallbackSelection.included),
        fallbackSelection.omittedCount,
        undefined,
        nonce,
        ownReplyIds
      );
      if (extraIds.size > 0) {
        const records = cappedTaskReplyRecords(promptConversation.messages
          .map((message, sequence) => ({ message, sequence }))
          .filter((record) => extraIds.has(record.message.id) && record.message.id !== triggerMessage.id && isPromptContextMessage(record.message)));
        // Read as they were measured: each one's whole turn's text.
        const extra = promptContextBlock(scope, { mode: "all_unseen" }, records, 0, "Replies to the tasks you gave in one turn", nonce,
          new Set([...ownReplyIds, ...records.map((record) => record.message.id)]));
        block = [block, extra].filter(Boolean).join("\n\n");
        resumeFallbackBlock = [resumeFallbackBlock, extra].filter(Boolean).join("\n\n");
      }
      if (advanceTo) {
        // The newest post this turn read (or an earlier turn did): the next
        // turn reads only posts made after it.
        const postsReadThrough = newestPostsReadThrough(
          advanceTo.message.createdAt,
          [pointer?.postsReadThrough, ...records.flatMap((record) => record.interimPostsOnly ? [record.message.createdAt] : [])]
        );
        const leftIds = records.flatMap(({ message, sequence }) => message.id !== triggerMessage.id && ownTurns.has(message.id) && sequence < advanceTo.sequence ? [message.id] : []);
        pointerAdvance = {
          scope,
          entry: placedByServer<ChatPromptContextPointerEntry>({
            messageId: advanceTo.message.id,
            sequence: advanceTo.sequence,
            ...(typeof advanceTo.message.createdAt === "string" && advanceTo.message.createdAt.trim()
              ? { createdAt: advanceTo.message.createdAt }
              : {}),
            ...(postsReadThrough ? { postsReadThrough } : {}),
            ...(leftIds.length > 0 ? { leftIds } : {})
          }, conversation.messages)
        };
        if (runId) {
          this.registerInFlightPromptContext(conversation.id, participant.id, pointerAdvance, runId);
        }
      }
    });
    return { block, resumeFallbackBlock, pointerAdvance };
  }

  registerInFlightPromptContext(
    conversationId: string,
    participantId: string,
    advance: ChatPromptContextPointerAdvance,
    runId: string
  ): void {
    const key = inFlightPromptContextKey(conversationId, participantId, advance.scope);
    const entries = (this.inFlightPromptContext.get(key) ?? []).filter((item) => item.runId !== runId);
    this.inFlightPromptContext.set(key, [...entries, { runId, entry: advance.entry }]);
  }

  /** The member's messages are written to its CLI in the order
   *  their gates were opened. `afterEarlier` false: this one is written
   *  without waiting for the messages whose gates were opened before it (the
   *  turn a member goes on in after its own compaction, whose place came
   *  before theirs: one of them may wait for it in the member's queue), and
   *  those after it still wait for it. */
  openMessageWriteGate(conversationId: string, participantId: string, afterEarlier = true): MessageWriteGate {
    const key = `${conversationId}:${participantId}`;
    const earlier = this.messageWriteOrder.get(key) ?? Promise.resolve();
    const previous = afterEarlier ? earlier : Promise.resolve();
    let markWritten!: () => void;
    const written = new Promise<void>((resolve) => { markWritten = resolve; });
    const tail = Promise.all([earlier, written]).then(() => undefined);
    this.messageWriteOrder.set(key, tail);
    void tail.then(() => {
      if (this.messageWriteOrder.get(key) === tail) {
        this.messageWriteOrder.delete(key);
      }
    });
    return { previous, markWritten };
  }

  /** The furthest context sent by a turn of this member that is still running. */
  inFlightPromptContextFloor(key: string): ChatPromptContextPointerEntry | undefined {
    const live = (this.inFlightPromptContext.get(key) ?? []).filter((item) => this.chat.activeRuns.chatRunControllers.has(item.runId));
    if (live.length === 0) {
      this.inFlightPromptContext.delete(key);
      return undefined;
    }
    this.inFlightPromptContext.set(key, live);
    let floor: ChatPromptContextPointerEntry | undefined;
    for (const item of live) {
      if (!floor || !promptContextPointerAtOrAfter(floor, item.entry)) {
        floor = item.entry;
      }
    }
    return floor;
  }

  releaseInFlightPromptContext(runId: string): void {
    for (const [key, entries] of this.inFlightPromptContext) {
      const remaining = entries.filter((item) => item.runId !== runId);
      if (remaining.length === 0) {
        this.inFlightPromptContext.delete(key);
      } else if (remaining.length !== entries.length) {
        this.inFlightPromptContext.set(key, remaining);
      }
    }
  }
}
