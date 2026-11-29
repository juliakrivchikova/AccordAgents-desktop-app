// A running reply in the order it was made, as Claude Code shows a turn in
// progress (the User, 2026-11-28): its words, and between them its steps,
// each run of steps folded into one line "N steps ›" where it was made; the
// newest run, when no words came after it, is the live line naming the step
// in progress, shimmering, at the bottom under the latest words. Its notices
// about the run itself and its posts stay where they came. The computer
// draws these pieces (chat-sessions-activity.tsx, chat-interim-posts.tsx);
// the phone gets them made, short (phoneLiveOrder), and draws the same.

import { splitLiveContentAtInterimPosts } from "./interimPosts";
import { chatActivityStandsAlone, chatInlineTranscriptSpans } from "./processingTranscript";
import { PHONE_ACTIVITY_ROW_CHARS, phoneActivityRow, phoneSessionsActivity, type PhoneActivityRow } from "./sessionsActivity";
import type { ChatAgentActivityEvent, ChatInterimPost } from "./types";

export type ChatLiveReplyPiece =
  /** Words of the reply: `text` is the text from `from` to `to` (its line
   *  ends made "\n"). */
  | { kind: "text"; text: string; from: number; to: number }
  /** A run of steps with no words between them; `live`: the newest, with no
   *  words after it (the live line). */
  | { kind: "steps"; events: ChatAgentActivityEvent[]; live: boolean }
  | { kind: "notice"; event: ChatAgentActivityEvent }
  | { kind: "post"; post: ChatInterimPost };

/** A running reply's words, steps, notices and posts in the order they came. */
export function chatLiveReplyPieces(
  content: string,
  events: readonly ChatAgentActivityEvent[],
  posts: readonly ChatInterimPost[]
): ChatLiveReplyPiece[] {
  const pieces: ChatLiveReplyPiece[] = [];
  // The runs hold the events as they came (not as placed), so a run whose
  // steps did not change is not drawn again on every streamed update.
  const byId = new Map(events.map((event) => [event.id, event]));
  const own = (event: ChatAgentActivityEvent): ChatAgentActivityEvent => byId.get(event.id) ?? event;
  // One part of the text (before a post, or after the last) and its events;
  // `base`: where the part starts in the whole text. Its length, back.
  const add = (partContent: string, partEvents: ChatAgentActivityEvent[], base: number): number => {
    const { normalized, spans } = chatInlineTranscriptSpans(partContent, partEvents);
    for (const span of spans) {
      if (span.kind === "text") {
        const text = normalized.slice(span.from, span.to);
        // Whitespace between two steps draws nothing, so it does not split their run.
        if (text.trim()) pieces.push({ kind: "text", text, from: base + span.from, to: base + span.to });
        continue;
      }
      if (chatActivityStandsAlone(span.event)) {
        pieces.push({ kind: "notice", event: own(span.event) });
        continue;
      }
      const last = pieces[pieces.length - 1];
      if (last?.kind === "steps") last.events.push(own(span.event));
      else pieces.push({ kind: "steps", events: [own(span.event)], live: false });
    }
    return normalized.length;
  };
  if (posts.length === 0) {
    add(content, [...events], 0);
  } else {
    const split = splitLiveContentAtInterimPosts(content, events, posts);
    let base = 0;
    for (const part of split.parts) {
      base += add(part.content, part.activityEvents, base);
      pieces.push({ kind: "post", post: part.post });
    }
    add(split.tail.content, split.tail.activityEvents, base);
  }
  let lastRun = -1;
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const piece = pieces[index]!;
    if (piece.kind === "text") break;
    if (piece.kind === "steps") {
      lastRun = index;
      break;
    }
  }
  // A step is drawn after the sentence it was made in; words written after
  // the newest step (the end of that sentence and more) mean the member is
  // writing, not at a step.
  const newest = newestStep(events);
  const text = content.replace(/\r\n/g, "\n");
  if (lastRun >= 0 && newest && !text.slice(Math.min(text.length, Math.max(0, newest.afterContentLength ?? 0))).trim()) {
    (pieces[lastRun] as Extract<ChatLiveReplyPiece, { kind: "steps" }>).live = true;
  }
  return pieces;
}

function newestStep(events: readonly ChatAgentActivityEvent[]): ChatAgentActivityEvent | undefined {
  let newest: ChatAgentActivityEvent | undefined;
  for (const event of events) {
    if (chatActivityStandsAlone(event)) continue;
    if (!newest) {
      newest = event;
      continue;
    }
    const delta = (event.afterContentLength ?? 0) - (newest.afterContentLength ?? 0);
    if (delta > 0 || (delta === 0 && event.sequence >= newest.sequence)) newest = event;
  }
  return newest;
}

/** A running reply's pieces as the phone gets them: words as where they sit
 *  in the row's text, runs as their newest rows (a Claude Code member's
 *  folded as its CLI folds them), how many steps each stands for and how
 *  many of its rows were left out, notices as their rows, posts by id. */
export type PhoneLivePiece =
  | { text: [number, number] }
  | { steps: number; key: number; rows: PhoneActivityRow[]; more?: number; live?: true; summary?: string }
  | { notice: PhoneActivityRow; key: number }
  | { post: string };

export interface PhoneLiveOrder {
  /** The length of the text the pieces' offsets are in (the row's text, its
   *  line ends made "\n"): a phone holding other text draws it without them. */
  len: number;
  pieces: PhoneLivePiece[];
}

/** At most this many pieces of one reply (the newest; of those left out,
 *  the newest PHONE_LIVE_HEAD_KEPT notices and posts are kept, their words
 *  between them merged, their steps not), and this many step rows in all
 *  (the newest runs first, PHONE_ACTIVITY_ROWS_MAX each at most). */
export const PHONE_LIVE_PIECES_MAX = 100;
export const PHONE_LIVE_HEAD_KEPT = 12;
export const PHONE_LIVE_ROWS_MAX = 36;

/**
 * The pieces of a running reply the phone draws it in, by its text as the
 * phone gets it (`text`). `offset`: how much of the reply's text was cut off
 * before it (the phone gets the newest part of a long one); the steps and
 * posts made there come first. Nothing without words or steps to place.
 */
export function phoneLiveOrder(
  text: string,
  events: readonly ChatAgentActivityEvent[] | undefined,
  posts: readonly ChatInterimPost[],
  options: { claude?: boolean; offset?: number } = {}
): PhoneLiveOrder | undefined {
  const offset = Math.max(0, options.offset ?? 0);
  const shift = <T extends { afterContentLength?: number }>(item: T): T =>
    offset > 0 && item.afterContentLength !== undefined ? { ...item, afterContentLength: Math.max(0, item.afterContentLength - offset) } : item;
  const all = chatLiveReplyPieces(text, (events ?? []).map(shift), posts.map(shift));
  if (!all.some((piece) => piece.kind === "text" || piece.kind === "steps")) return undefined;
  let pieces = all;
  const lead: ChatLiveReplyPiece[] = [];
  if (all.length > PHONE_LIVE_PIECES_MAX) {
    const dropped = all.slice(0, all.length - PHONE_LIVE_PIECES_MAX);
    pieces = all.slice(-PHONE_LIVE_PIECES_MAX);
    // What the member said and what happened to the run stay: the newest of
    // the posts and notices left out, the words between them merged.
    const said = dropped.filter((piece) => piece.kind === "post" || piece.kind === "notice");
    const keptSaid = new Set<ChatLiveReplyPiece>(said.slice(-PHONE_LIVE_HEAD_KEPT));
    for (const piece of dropped) {
      if (keptSaid.has(piece)) {
        lead.push(piece);
        continue;
      }
      if (piece.kind !== "text") continue;
      const last = lead[lead.length - 1];
      if (last?.kind === "text") lead[lead.length - 1] = { ...last, to: piece.to };
      else lead.push(piece);
    }
  }
  let budget = PHONE_LIVE_ROWS_MAX;
  const runs = new Map<ChatLiveReplyPiece, PhoneLivePiece>();
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const piece = pieces[index]!;
    if (piece.kind !== "steps") continue;
    const made = phoneSessionsActivity(piece.events, { claude: options.claude, live: piece.live });
    const rows = made?.activity ?? [];
    const kept = rows.slice(rows.length - Math.min(rows.length, budget));
    budget -= kept.length;
    const more = (made?.activityMore ?? 0) + rows.length - kept.length;
    runs.set(piece, {
      steps: piece.events.length,
      key: piece.events[0]!.sequence,
      rows: kept,
      ...(more > 0 ? { more } : {}),
      ...(piece.live ? { live: true as const } : {}),
      ...(made?.activityLiveSummary ? { summary: made.activityLiveSummary } : {})
    });
  }
  const order = [...lead, ...pieces].map((piece): PhoneLivePiece => {
    switch (piece.kind) {
      case "text": return { text: [piece.from, piece.to] };
      case "steps": return runs.get(piece)!;
      case "notice": return { notice: shortRow(phoneActivityRow(piece.event)), key: piece.event.sequence };
      case "post": return { post: piece.post.id };
    }
  });
  return { len: text.replace(/\r\n/g, "\n").length, pieces: order };
}

function shortRow(row: PhoneActivityRow): PhoneActivityRow {
  return row.text.length > PHONE_ACTIVITY_ROW_CHARS ? { ...row, text: `${row.text.slice(0, PHONE_ACTIVITY_ROW_CHARS - 1).trimEnd()}…` } : row;
}
