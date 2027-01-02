import { isOwed, type QueueEntry } from "../queue/entry";
import type { SendFailure } from "../queue/send-log";
import { clockOf, dayAndClockOf } from "../view/time";

export const thingsHaveNotArrived = (owed: number): string => `${owed === 1 ? "1 thing you sent has" : `${owed} things you sent have`} not reached your server yet`;

/** What became of all she sent. Where the log names something that went nowhere, no more is said than that nothing waits. */
export const whatArrived = (entries: readonly QueueEntry[], failures: readonly SendFailure[]): string => {
  const owed = entries.filter(isOwed).length;
  if (owed > 0) return `${thingsHaveNotArrived(owed)}. ${owed === 1 ? "It is" : "They are"} tried again while the app is open.`;
  return failures.some(({ cause, notStarted }) => notStarted || cause === "refused" || cause === "phone") ? "Nothing is waiting to be sent." : "Everything you sent has reached your server.";
};

/** "14:02", or "24 Dec, 14:02" of another day. */
export const timeOfTry = (at: string, now = new Date()): string => new Date(at).toDateString() === now.toDateString() ? clockOf(at) : dayAndClockOf(at);

/** Undefined where there was one. */
export const triesOf = ({ count = 1, firstAt = "", at }: SendFailure): string | undefined => {
  const [first, last] = [timeOfTry(firstAt), timeOfTry(at)];
  return count > 1 ? `${count} tries, ${first === last ? last : `${first}–${last}`}` : undefined;
};

/** What it was. The other kinds are named in their own text ("Stop @drew", "Pin “Release notes”"). */
export const whatFailed = ({ kind, text }: Pick<SendFailure, "kind" | "text">): string => {
  switch (kind) {
    case "message.created":
      return `Message “${text}”`;
    case "message.system":
      return `Note “${text}”`;
    case "card.answer":
      return `Answer: ${text}`;
    case "conversation.create":
      return `New chat: ${text}`;
    case "turn.stop":
    case "turn.edit":
    case "request.stop":
    case "message.remove":
    case "paper.act":
    case "conversation.pin":
    case "conversation.view":
      return text;
  }
};
