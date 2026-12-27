/** When a message was sent, as the member reads it (the User, 2026-12-26: the
 *  agent sees it on every message, hers and other agents'). */

import type { ChatMessage } from "../../../../shared/types";

const two = (value: number): string => String(value).padStart(2, "0");

type Sent = Pick<ChatMessage, "createdAt" | "metadata">;

/** `2026-12-26 14:05:12 +02:00`: this device's clock with its offset, so it
 *  reads the same wherever the member runs; "" for a message with no time.
 *  A finished reply was sent as its turn ended (`createdAt` is its start). */
export function sentTime(message: Sent): string {
  const at = new Date(message.metadata?.processingTranscript?.capturedAt ?? message.createdAt);
  if (Number.isNaN(at.getTime())) return "";
  const offset = -at.getTimezoneOffset();
  const zone = `${offset < 0 ? "-" : "+"}${two(Math.floor(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`;
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())} ${zone}`;
}

/** The time as a block's first marker (or a chat line's head) carries it. */
export function sentMark(message: Sent): string {
  const time = sentTime(message);
  return time && `, ${time}`;
}
