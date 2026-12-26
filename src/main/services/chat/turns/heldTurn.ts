/** A member's turn as the TurnQueue holds it while it waits or runs, and
 *  what the queue reads off it. */

import type { ChatMessage } from "../../../../shared/types";

/** What the turn a request went out in ended with: its messages (none: it
 *  did not run), or `stopped` when the User stopped it before the member
 *  started. */
export type CombinedReply = ChatMessage[] | "stopped";

/** A request taken into another's turn that the User stopped before the
 *  member started: it ends stopped with it, as a Stop of that reply ends
 *  every request it answers. */
export class CombinedTurnStopped extends Error {
  constructor() { super("Chat run cancelled."); }
}

/** Where a turn goes among the member's turns (reserveParticipantTurn):
 *  `next` right after what runs now, before every turn already waiting (a
 *  member's own compaction and the turn it goes on in, a request delivered now
 *  to a member whose CLI cannot take it mid-turn, once its running turn is
 *  cut); `live` into the member's live CLI at once, as a message typed there
 *  mid-turn (it waits only for an operation on its session); `elsewhere` for
 *  a member on another device, which orders its turns there: nothing here
 *  waits for it, and the turns waiting here wait for it.
 *
 *  A member's own compaction goes before a request delivered now that has not
 *  begun (asked before it or while it waits), and such a request goes right
 *  after the compaction, before the turn the member goes on in (as the User's
 *  own message does): nothing delivered now waits for that turn to end, and
 *  that turn never waits for something that waits for it. A member whose CLI
 *  takes a message mid-turn takes it into the turn that runs while its own
 *  compaction waits for that turn to end (the turn that asked for it goes on
 *  working): the compaction begins once nothing of the member runs. */
export type TurnPriority = "next" | "live" | "elsewhere";

export interface HeldTurn {
  /** Settled once the turn is released. */
  done: Promise<void>;
  operation: boolean;
  mode: "exclusive" | "shared" | "following";
  byUser: boolean;
  userFirst: boolean;
  /** A request the chat's main session delivered now (deliveryPriority). */
  deliveredNow: boolean;
  running: boolean;
  ended: boolean;
  /** What a turn put first waits for as it was asked (priorityWaitsFor). */
  after: HeldTurn[];
  priority?: TurnPriority;
  /** A request from another member that may go out with the ones waiting
   *  next to it (takeCombinableTurns). */
  combinable?: { trigger: ChatMessage; chars: number; runId: string };
  /** Taken into the turn of the request before it: its reply answers it
   *  (`stopped`: that reply was stopped before the member started). */
  combinedInto?: Promise<CombinedReply>;
  /** Its message goes to the member now: no other turn takes it any more. */
  letGo?: boolean;
  /** Ends its wait once it is taken into another turn, or sent now. */
  wake?: () => void;
  /** Sent now (joinRunningTurn): it goes into the member's running turn, as
   *  a message delivered now does (`live`). */
  joinNow?: boolean;
  /** Sent now as it was posted, a scheduled task's post (postJoinsRunningTurn):
   *  it never cuts a turn of the member, nor joins one that ended meanwhile. */
  postJoin?: boolean;
  /** Such a post its CLI did not take into the running turn: her own Send now
   *  on it cuts that turn for it, as for any message (RunCancel.deliverNow). */
  cutForSendNow?: () => void;
  /** A turn of the member ran as it began (joinNow): its message waits in
   *  the member's CLI behind the running step. */
  joinedBehind?: boolean;
  /** The User's own message into the member's live CLI (a Claude Code
   *  member): it goes into the turn that runs, as one typed there mid-turn,
   *  and waits only for operations on the member's session asked before it
   *  (chainedReservation); turns that wait go after it. Its Send now takes it past
   *  those operations too (joinRunningTurn). */
  userLive?: boolean;
}

/** A member's own compaction (SelfCompaction). */
export function ownCompaction(turn: HeldTurn): boolean {
  return turn.priority === "next" && turn.operation && !turn.deliveredNow;
}

/** The turn a member goes on in after its own compaction
 *  (SelfCompactionResumes.holdGoOnTurn). */
export function goOnTurn(turn: HeldTurn): boolean {
  return turn.priority === "next" && turn.userFirst && !turn.operation;
}

/** A message into the member's live CLI (a request delivered now, the User's
 *  own message to a Claude Code member): it may go into the member's running
 *  turn while the member's own compaction waits for that turn. */
export function wentIntoRunningTurn(turn: HeldTurn): boolean {
  return turn.priority === "live" || turn.joinNow === true || (turn.byUser && turn.mode === "shared" && !turn.priority);
}

export function setOf<T>(map: Map<string, Set<T>>, key: string): Set<T> {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  return set;
}
