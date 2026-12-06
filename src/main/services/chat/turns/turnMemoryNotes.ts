import type { ChatParticipant, ChatParticipantSession, Conversation } from "../../../../shared/types";
import { MEMORY_PICKS_OFF_MS, memoryAccessNow, memoryIndex, memoryPicks } from "../../memoryTools";
import { memoryIndexKey } from "../members/roleRuntime";
import type { MemberSessions } from "../sessions/memberSessions";

/** What one turn carries of members' memory: the list of every note the
 *  member sees (when it is due) and the notes picked for this message. */
export interface TurnMemoryNotes {
  list?: string;
  picks?: string;
}

/** The memory a message carries itself, the list first. */
export function memoryNotesBlock(notes: TurnMemoryNotes, listElsewhere = false): string | undefined {
  return [listElsewhere ? undefined : notes.list, notes.picks].filter(Boolean).join("\n\n") || undefined;
}

/** Members' memory for one turn: the list of notes goes with a session's
 *  first turn and after the context was compacted; instructions given again
 *  do not bring it again (the session has it). It is asked as the turn
 *  starts, while the rest of the turn is prepared (it never fails), and
 *  `block()` waits for it where the prompt is built: the list and the notes
 *  picked for this message apart, as the list of a new session goes with its
 *  instructions where its CLI has a way for them (participantTurn). */
export function startTurnMemoryNotes(
  sessions: Pick<MemberSessions, "memoryAccess" | "memoryIndexDue" | "memoryPicksOffUntil" | "memoryPicksShown">,
  turn: {
    conversation: Conversation;
    participant: ChatParticipant;
    session: ChatParticipantSession;
    isResumingSession: boolean;
    importNotTold: boolean;
    continuation?: boolean;
    triggerContent: string;
    /** The notes its own CLI loads by itself (its memory as the folder it
     *  runs in has it): not listed or picked for it. */
    ownCliMemory: () => Promise<string[]>;
  }
): { block: () => Promise<TurnMemoryNotes> } {
  const { conversation, participant, session, ownCliMemory } = turn;
  const memoryKey = memoryIndexKey(conversation.id, participant.id);
  // Picks off for a while (no key, the server not picking now): a session
  // told that notes come with each message gets the list instead.
  const memoryPicksOff = Date.now() < sessions.memoryPicksOffUntil;
  const memoryIndexIsDue = !turn.isResumingSession || turn.importNotTold || sessions.memoryIndexDue.has(memoryKey) ||
    (memoryPicksOff && Boolean(session.memoryNotesPicked));
  const memoryActor = { conversationId: conversation.id, participantId: participant.id };
  const memoryIndexPending = memoryIndexIsDue
    ? ownCliMemory().then((places) => memoryIndex(memoryAccessNow(sessions.memoryAccess), memoryActor, undefined, !memoryPicksOff, places))
    : undefined;
  // The notes that fit this message, by meaning (only with the User's
  // OpenAI key; none for replies coming back). A note given earlier in the
  // session is not given again until it changes; a session told its list
  // anew starts over.
  if (memoryIndexIsDue) sessions.memoryPicksShown.delete(memoryKey);
  const shownPicks = sessions.memoryPicksShown.get(memoryKey);
  const memoryPicksPending = turn.continuation || memoryPicksOff ? undefined : ownCliMemory().then((places) => memoryPicks(
    memoryAccessNow(sessions.memoryAccess), memoryActor, turn.triggerContent,
    [...(shownPicks ?? new Map<string, number>())].map(([id, version]) => ({ id, version })), undefined, places
  ));
  return {
    block: async () => {
      let memoryIndexResult = await memoryIndexPending;
      const memoryPicksResult = await memoryPicksPending;
      // Told (now or before) that notes come with each message, and the server
      // said it picks none now: the list, in this turn.
      if (memoryPicksResult?.off && memoryPicksResult.answered && (memoryIndexResult ? memoryIndexResult.picks : session.memoryNotesPicked)) {
        memoryIndexResult = await memoryIndex(memoryAccessNow(sessions.memoryAccess), memoryActor, undefined, false, await ownCliMemory());
      }
      if (memoryPicksResult?.off) sessions.memoryPicksOffUntil = Date.now() + MEMORY_PICKS_OFF_MS;
      if (memoryPicksResult?.notes.length) {
        const shown = sessions.memoryPicksShown.get(memoryKey) ?? new Map<string, number>();
        for (const note of memoryPicksResult.notes) shown.set(note.id, note.version);
        sessions.memoryPicksShown.set(memoryKey, shown);
      }

      // Shown again after a compaction until the server's list was given.
      if (memoryIndexResult?.delivered) {
        sessions.memoryIndexDue.delete(memoryKey);
        if (memoryIndexResult.picks) session.memoryNotesPicked = true;
        else delete session.memoryNotesPicked;
      }
      // Told that notes come with each message, and the server did not answer
      // for picks: the list goes with the next turn (it waits for nobody now).
      if (memoryPicksResult?.off && session.memoryNotesPicked) sessions.memoryIndexDue.add(memoryKey);
      return { list: memoryIndexResult?.text || undefined, picks: memoryPicksResult?.text || undefined };
    }
  };
}
