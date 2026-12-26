import { SCRIPT_MAX_MESSAGES_PER_HOUR } from "../../../../shared/scripts";
import type { ScriptRateState } from "../../scriptStore";
import { iso } from "../scriptText";

/** Whether the task's hourly limits keep its next message waiting now: the
 *  one its creator set on wake-ups, and the one on every message. */
export function overHourlyLimit(rate: ScriptRateState, maxWakeupsPerHour: number, wakes: boolean): boolean {
  return (wakes && rate.wakeups.length >= maxWakeupsPerHour) || rate.posts.length >= SCRIPT_MAX_MESSAGES_PER_HOUR;
}

/** Counts one message before it is posted, so posts going at once cannot all pass. */
export function countPost(rate: ScriptRateState, now: number, wakes: boolean): string {
  const at = iso(now);
  rate.posts.push(at);
  if (wakes) rate.wakeups.push(at);
  return at;
}

/** Takes back the count of a message that could not be posted. */
export function uncountPost(rate: ScriptRateState, at: string, wakes: boolean): void {
  for (const counted of wakes ? [rate.posts, rate.wakeups] : [rate.posts]) {
    const index = counted.indexOf(at);
    if (index >= 0) counted.splice(index, 1);
  }
}
