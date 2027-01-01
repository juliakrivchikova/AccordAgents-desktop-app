import type { CliAgentOutputEvent } from "../../cliAgents";
import { appendChatActivity } from "./replyMessages";
import type { ChatActivityAccumulator } from "./types";

/** A call written faster than this has its own row only, with no words before them. */
export const BEGUN_CALL_SHOWN_AFTER_MS = 500;
/** What a call being written says stays this long at least, so its row never flashes one text and then another. */
export const BEGUN_CALL_WORDS_STAY_MS = 700;

interface BegunCall {
  event: CliAgentOutputEvent;
  begunAt: number;
  showAt: number;
  shownAt?: number;
  /** The call came, its row is among the steps: only the words it showed by stay a moment longer. */
  made?: boolean;
}

/**
 * The calls a member is writing now (CliAgentOutputEvent.activityBegun): the
 * live line from their start, as it waited for a long call's arguments with
 * nothing under the words (the User, 2027-01-01). They are laid over the
 * run's steps as it is shown and are never among them, so one that is never
 * made (Stop, a retry, the process gone) leaves nothing in the reply.
 */
export class BegunCalls {
  private readonly calls = new Map<string, BegunCall>();

  /** Takes an event of the run in; whether what is shown changes with it. */
  note(event: CliAgentOutputEvent, now: number): boolean {
    const id = event.activityItemId;
    const call = id ? this.calls.get(id) : undefined;
    if (id && event.activityBegun && !call) this.calls.set(id, { event, begunAt: now, showAt: now + BEGUN_CALL_SHOWN_AFTER_MS });
    if (!id || !call || event.activityBegun) return false;
    if (!event.activityRemove && call.shownAt !== undefined && now < call.shownAt + BEGUN_CALL_WORDS_STAY_MS && event.text.trim() !== call.event.text) call.made = true;
    else this.calls.delete(id);
    return call.shownAt !== undefined;
  }

  /** None of them is made any more; whether one was shown. */
  clear(): boolean {
    const shown = [...this.calls.values()].some((call) => call.shownAt !== undefined);
    this.calls.clear();
    return shown;
  }

  /** The run's steps as they are shown now: with the calls being written after them, each the row it will be. */
  over(activity: ChatActivityAccumulator, runId: string, afterContentLength: number | undefined, now: number): ChatActivityAccumulator {
    let shown = activity;
    for (const [id, call] of this.calls) {
      if (!call.made) {
        if (now < call.showAt) continue;
        call.shownAt ??= now;
        shown = appendChatActivity(runId, shown, call.event, { createdAt: new Date(call.begunAt).toISOString(), afterContentLength });
      } else if (now < call.shownAt! + BEGUN_CALL_WORDS_STAY_MS && activity.events.at(-1)?.itemId === id) {
        shown = appendChatActivity(runId, shown, { kind: "tool", text: call.event.text, activityItemId: id });
      } else {
        this.calls.delete(id);
        // Its row says its own words now: the next call leaves them as long.
        for (const next of this.calls.values()) if (next.shownAt === undefined) next.showAt = Math.max(next.showAt, now + BEGUN_CALL_WORDS_STAY_MS);
      }
    }
    return shown;
  }

  /** When what is shown changes by itself: in how many ms. */
  nextChangeIn(now: number): number | undefined {
    const at = [...this.calls.values()].flatMap((call) =>
      call.made ? [call.shownAt! + BEGUN_CALL_WORDS_STAY_MS] : call.shownAt === undefined ? [call.showAt] : []);
    return at.length > 0 ? Math.max(0, Math.min(...at) - now) : undefined;
  }
}
