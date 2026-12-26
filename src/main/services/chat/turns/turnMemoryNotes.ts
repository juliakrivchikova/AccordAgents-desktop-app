import type { MemoryShownNote } from "../../../../shared/memory";
import type { ChatParticipant, ChatParticipantSession, Conversation } from "../../../../shared/types";
import { MEMORY_PICKS_OFF_MS, droppedFullNotes, memoryAccessNow, memoryFullNotesChange, memoryFullNotesChanged, memoryIndex, memoryPicks } from "../../memoryTools";
import { memoryIndexKey } from "../members/roleRuntime";
import type { MemberSessions } from "../sessions/memberSessions";

/** What one turn carries of members' memory. */
export interface TurnMemoryNotes {
  /** The list of every note the member sees, notes loaded in full first,
   *  when the session is to be told it now (a new session, after a
   *  compaction): in a new session's instructions, else in the message. */
  list?: string;
  /** The list as it is now, for the instructions of a CLI launched for this
   *  turn (Claude Code, Codex): the CLI renders its system prompt from them
   *  again once it compacts, its own compaction included. */
  instructionsList?: string;
  /** Notes loaded in full added, changed or dropped since the session got them. */
  fullNotes?: string;
  /** The notes loaded in full the session has once its CLI read this turn's
   *  message (ChatParticipantSession.memoryFullNotesGiven): kept only then,
   *  so a turn that never reached the CLI gives them again. */
  fullNotesGiven?: MemoryShownNote[];
  /** The notes picked by meaning for this message. */
  picks?: string;
  /** The server's list was given with this turn (`list`): once its CLI read
   *  the turn, the list is not due any more (TurnPrompt). */
  listGiven?: boolean;
}

/** The memory a message carries itself, the list first. */
export function memoryNotesBlock(notes: TurnMemoryNotes, listElsewhere = false): string | undefined {
  return [listElsewhere ? undefined : notes.list, notes.fullNotes, notes.picks].filter(Boolean).join("\n\n") || undefined;
}

/** The list for the instructions of a CLI launched with no turn of its own
 *  (a compaction that finds no live process): the one the last launch had,
 *  else read now as a turn reads it, so the CLI starts as its next turn
 *  would start it. */
export async function launchMemoryList(
  sessions: Pick<MemberSessions, "memoryAccess" | "memoryPicksOffUntil" | "memoryInstructionsList" | "memberSkills">,
  actor: { conversationId: string; participantId: string },
  ownCliMemory: () => Promise<string[]>
): Promise<string | undefined> {
  const memoryKey = memoryIndexKey(actor.conversationId, actor.participantId);
  const last = sessions.memoryInstructionsList.get(memoryKey);
  if (last) return last;
  const read = await memoryIndex(memoryAccessNow(sessions.memoryAccess), actor, undefined, Date.now() >= sessions.memoryPicksOffUntil, await ownCliMemory(),
    await sessions.memberSkills.ready(actor));
  if (read.delivered) sessions.memoryInstructionsList.set(memoryKey, read.text);
  return read.text || undefined;
}

/** Members' memory for one turn: the list of notes goes with a session's
 *  first turn and after the context was compacted; instructions given again
 *  do not bring it again (the session has it). A CLI that takes instructions
 *  at launch (`instructionsTakeList`) gets the list with them on every
 *  launch, read anew for each turn but replies coming back. The notes loaded
 *  in full that changed since the session got them go with the message. It
 *  is asked as the turn starts, while the rest of the turn is prepared (it
 *  never fails), and `block()` waits for it where the prompt is built. */
export function startTurnMemoryNotes(
  sessions: Pick<MemberSessions, "memoryAccess" | "memoryIndexDue" | "memoryPicksOffUntil" | "memoryPicksShown" | "memoryInstructionsList" | "memoryIndexOffUntil" | "memberSkills">,
  turn: {
    conversation: Conversation;
    participant: ChatParticipant;
    session: ChatParticipantSession;
    isResumingSession: boolean;
    importNotTold: boolean;
    continuation?: boolean;
    triggerContent: string;
    /** Its CLI takes the session's instructions at launch (not the prompt
     *  fallback): the list goes with them. */
    instructionsTakeList: boolean;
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
  // Read for the instructions too, but for replies coming back (their CLI
  // keeps running; the last list read serves one launched for them), and
  // while the server is not answering (the last list serves then).
  const memoryIndexOff = Date.now() < sessions.memoryIndexOffUntil;
  const readList = memoryIndexIsDue || (turn.instructionsTakeList && !turn.continuation && !memoryIndexOff);
  const memoryActor = { conversationId: conversation.id, participantId: participant.id };
  // Its runbooks as skills, in the folder its CLI is launched with: made
  // before the CLI starts (block waits for it). Its list and picks leave
  // them out once the folder holds them (the first time, after it does).
  const skillsPending = ownCliMemory().then((places) => sessions.memberSkills.sync(memoryAccessNow(sessions.memoryAccess), memoryActor, participant.kind, places));
  const skillsGiven = sessions.memberSkills.ready(memoryActor).then((ready) => ready || skillsPending);
  const memoryIndexPending = readList
    ? Promise.all([ownCliMemory(), skillsGiven]).then(([places, skills]) => memoryIndex(memoryAccessNow(sessions.memoryAccess), memoryActor, undefined, !memoryPicksOff, places, skills))
    : undefined;
  // The notes loaded in full, asked alone when no list is read.
  const fullNotesPending = !readList && !turn.continuation && turn.isResumingSession && !memoryIndexOff
    ? ownCliMemory().then((places) => memoryFullNotesChanged(memoryAccessNow(sessions.memoryAccess), memoryActor, session.memoryFullNotesGiven ?? [], undefined, places))
    : undefined;
  // The notes that fit this message, by meaning (only with the User's
  // OpenAI key; none for replies coming back). A note given earlier in the
  // session is not given again until it changes; a session told its list
  // anew starts over.
  if (memoryIndexIsDue) sessions.memoryPicksShown.delete(memoryKey);
  const shownPicks = sessions.memoryPicksShown.get(memoryKey);
  const memoryPicksPending = turn.continuation || memoryPicksOff ? undefined : Promise.all([ownCliMemory(), skillsGiven]).then(([places, skills]) => memoryPicks(
    memoryAccessNow(sessions.memoryAccess), memoryActor, turn.triggerContent,
    [...(shownPicks ?? new Map<string, number>())].map(([id, version]) => ({ id, version })), undefined, places, skills
  ));
  return {
    block: async () => {
      await skillsPending;
      let memoryIndexResult = await memoryIndexPending;
      const memoryPicksResult = await memoryPicksPending;
      let listDue = memoryIndexIsDue;
      // Told (now or before) that notes come with each message, and the server
      // said it picks none now: the list, in this turn.
      if (memoryPicksResult?.off && memoryPicksResult.answered && (listDue ? memoryIndexResult?.picks : session.memoryNotesPicked)) {
        memoryIndexResult = await memoryIndex(memoryAccessNow(sessions.memoryAccess), memoryActor, undefined, false, await ownCliMemory(), await skillsGiven);
        listDue = true;
      }
      if (memoryPicksResult?.off) sessions.memoryPicksOffUntil = Date.now() + MEMORY_PICKS_OFF_MS;
      if (memoryPicksResult?.notes.length) {
        const shown = sessions.memoryPicksShown.get(memoryKey) ?? new Map<string, number>();
        for (const note of memoryPicksResult.notes) shown.set(note.id, note.version);
        sessions.memoryPicksShown.set(memoryKey, shown);
      }
      // Kept for a launch with no turn of its own (a compaction), which
      // then starts the CLI as this turn did. The last list given when this
      // one failed; with none, what the failure says (the session learns
      // memory is not reachable now).
      if (memoryIndexResult?.delivered) sessions.memoryInstructionsList.set(memoryKey, memoryIndexResult.text);
      const instructionsList = turn.instructionsTakeList
        ? (memoryIndexResult?.delivered ? memoryIndexResult.text : sessions.memoryInstructionsList.get(memoryKey) ?? (memoryIndexResult?.text || undefined))
        : undefined;

      let list: string | undefined;
      let fullNotes: string | undefined;
      let given: MemoryShownNote[] | undefined;
      let listGiven = false;
      if (listDue) {
        list = memoryIndexResult?.text || undefined;
        // Due (after a compaction, say) until a turn that carried the
        // server's list reached the CLI (TurnPrompt.finishTurnCompactionState).
        if (memoryIndexResult?.delivered) {
          listGiven = Boolean(list);
          if (memoryIndexResult.picks) session.memoryNotesPicked = true;
          else delete session.memoryNotesPicked;
          given = memoryIndexResult.full?.map(({ id, version }) => ({ id, version }));
          // The list has what holds now; a session going on also remembers what it was given before.
          if (given && turn.isResumingSession) fullNotes = droppedFullNotes(session.memoryFullNotesGiven ?? [], given);
        }
      } else {
        // The session keeps the list it was given: only what changed of the
        // notes loaded in full goes with the message.
        const change = memoryIndexResult?.full
          ? memoryFullNotesChange(session.memoryFullNotesGiven ?? [], memoryIndexResult.full)
          : await fullNotesPending;
        fullNotes = change?.text;
        given = change?.current;
        if (change && "unanswered" in change && change.unanswered) sessions.memoryIndexOffUntil = Date.now() + MEMORY_PICKS_OFF_MS;
      }
      // The server did not answer for the list: turns stop waiting for it a while.
      if (memoryIndexResult?.unanswered) sessions.memoryIndexOffUntil = Date.now() + MEMORY_PICKS_OFF_MS;
      // Told that notes come with each message, and the server did not answer
      // for picks: the list goes with the next turn (it waits for nobody now).
      if (memoryPicksResult?.off && session.memoryNotesPicked) sessions.memoryIndexDue.add(memoryKey);
      return { list, instructionsList, fullNotes, ...(given ? { fullNotesGiven: given } : {}), picks: memoryPicksResult?.text || undefined, ...(listGiven ? { listGiven } : {}) };
    }
  };
}
