import { isOwed, type QueueEntry } from "../queue/entry";
import type { SendFailure, SendFailureGroup } from "../queue/send-log";
import { clockOf, dayAndClockOf } from "../view/time";

export const thingsOwed = (entries: readonly QueueEntry[]): number => entries.filter(isOwed).length;

export const thingsHaveNotArrived = (owed: number): string => `${owed === 1 ? "1 thing you sent has" : `${owed} things you sent have`} not reached your server yet`;

/** "14:02", or "24 Dec, 14:02" of another day. */
export const timeOfTry = (at: string, now = new Date()): string => new Date(at).toDateString() === now.toDateString() ? clockOf(at) : dayAndClockOf(at);

export const triesOf = ({ count, firstAt, at }: SendFailureGroup): string => `${count} tries, ${timeOfTry(firstAt)}–${timeOfTry(at)}`;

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
    case "conversation.pin":
    case "conversation.view":
      return text;
  }
};
