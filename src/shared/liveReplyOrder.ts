// A running reply in the order it was made, as Claude Code shows a turn in
// progress (the User, 2026-11-28): its words, and between them its steps,
// each run of steps folded into one line "N steps ›" where it was made; the
// newest run, when no words came after it, is the live line naming the step
// in progress, shimmering, at the bottom under the latest words. Its notices
// about the run itself and its posts stay where they came. The computer
// draws these pieces (chat-sessions-activity.tsx, chat-interim-posts.tsx);
// the phone gets them made, short (phoneLiveOrder), and draws the same.

import { splitLiveContentAtInterimPosts } from "./interimPosts";
import { isReplyCardEvent, replyCardApprovalId, withoutQuestionBlocks } from "./replyCards";
import {
  chatActivityEventsForSegment, chatActivityStandsAlone, chatInlineTranscriptBlocks, chatInlineTranscriptParts, chatInlineTranscriptSpans,
  type ChatProcessingTranscriptView
} from "./processingTranscript";
import { PHONE_ACTIVITY_ROW_CHARS, phoneActivityRow, phoneSessionsActivity, stepRunLabel, type PhoneActivityRow } from "./sessionsActivity";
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
  return liveRunMarked(withoutQuestionBlocks(pieces, (piece) => piece.kind === "steps" ? piece.events : undefined, isCardPiece), events, content);
}

function isCardPiece(piece: ChatLiveReplyPiece): boolean {
  return piece.kind === "notice" && isReplyCardEvent(piece.event);
}

/** The newest run, with no words after it, marked the live line. */
function liveRunMarked(pieces: ChatLiveReplyPiece[], events: readonly ChatAgentActivityEvent[], content: string): ChatLiveReplyPiece[] {
  let lastRun = -1;
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const piece = pieces[index]!;
    // An answered card after the newest run: the turn went on past it.
    if (piece.kind === "text" || isCardPiece(piece)) break;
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
  | { steps: number; key: number; rows: PhoneActivityRow[]; more?: number; live?: true; summary?: string; at?: string }
  | { notice: PhoneActivityRow; key: number; at?: string }
  /** An answered card the turn asked, by its id, where it was asked
   *  (replyCards.ts); an older phone places it by `at` instead. */
  | { card: string; at?: string }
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
 * A running answer to a member, cut at its newest step, card or post: the words its
 * turn wrote before them, drawn in the turn like any reply's, and the answer
 * after them, which its "Replied" row stands for (the User, 2026-12-13:
 * «нахера в ответ участнику писать что-то для меня?»).
 */
export function replyAnswerSplit(text: string, events: readonly { afterContentLength?: number }[] | undefined): { turn: string; answer: string } {
  const at = Math.min(text.length, Math.max(0, ...(events ?? []).map((event) => event.afterContentLength ?? 0)));
  return { turn: text.slice(0, at), answer: text.slice(at) };
}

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
      ...madeAt(piece.events[0]!),
      ...(more > 0 ? { more } : {}),
      ...(piece.live ? { live: true as const } : {}),
      ...(made?.activityLiveSummary ? { summary: made.activityLiveSummary } : {})
    });
  }
  const order = [...lead, ...pieces].map((piece): PhoneLivePiece => {
    switch (piece.kind) {
      case "text": return { text: [piece.from, piece.to] };
      case "steps": return runs.get(piece)!;
      case "notice": return phoneNotice(piece.event);
      case "post": return { post: piece.post.id };
    }
  });
  return { len: text.replace(/\r\n/g, "\n").length, pieces: order };
}

/** When a run of steps or a notice began: the phone puts an answered card
 *  its turn asked after the last piece begun by then (replyCards.ts). */
function madeAt(event: Pick<ChatAgentActivityEvent, "createdAt">): { at?: string } {
  return typeof event.createdAt === "string" && event.createdAt ? { at: event.createdAt } : {};
}

/** A notice about the run, or an answered card the turn asked. */
function phoneNotice(event: ChatAgentActivityEvent): { notice: PhoneActivityRow; key: number; at?: string } | { card: string; at?: string } {
  const card = replyCardApprovalId(event);
  return card ? { card, ...madeAt(event) } : { notice: shortRow(phoneActivityRow(event)), key: event.sequence, ...madeAt(event) };
}

function shortRow(row: PhoneActivityRow): PhoneActivityRow {
  return row.text.length > PHONE_ACTIVITY_ROW_CHARS ? { ...row, text: `${row.text.slice(0, PHONE_ACTIVITY_ROW_CHARS - 1).trimEnd()}…` } : row;
}

/** A finished reply's turn as the phone gets it, in the order it came (the
 *  User, 2026-12-13): the words it wrote before its final text, and between
 *  them its steps. The fold on the phone, as on the computer, closes only the
 *  steps: every text stays in view. The final text is the row's own. */
export type PhoneWorkedPiece =
  | { words: string }
  /** `label`: the closed block's one line (stepRunLabel); an older server sends none. */
  | { steps: number; key: number; label?: string; rows: PhoneActivityRow[]; more?: number; at?: string }
  | { notice: PhoneActivityRow; key: number; at?: string }
  | { card: string; at?: string }
  /** How many earlier pieces a long turn's newest ones left out. */
  | { earlier: number };

/** The words of one reply the phone gets at most (the newest), its pieces,
 *  and its step rows in all (the newest runs first). */
export const PHONE_WORKED_WORDS_MAX = 24_000;
export const PHONE_WORKED_PIECES_MAX = 80;
export const PHONE_WORKED_ROWS_MAX = 36;

type TurnBlock = ReturnType<typeof chatInlineTranscriptBlocks>[number];

/**
 * A finished reply's turn before its final text, in the order it came: the
 * words it wrote, each block of steps between them (before the first words
 * and after the last too) and its notices and answered cards, each where it
 * was made. The computer and the phone draw the same blocks.
 */
export function finishedTurnBlocks(view: ChatProcessingTranscriptView | undefined, events: readonly ChatAgentActivityEvent[] | undefined): TurnBlock[] {
  const all = [...(events ?? [])];
  const blocks: TurnBlock[] = [];
  // A `key: "full"` segment (`renderFinalContent: false`) carries the whole
  // transcript for the classic view's replacing expansion; the sessions view
  // (desktop and phone) always renders the reply's final text below, so only
  // prefix segments belong here while all steps stay in the tail.
  const hasPrefix = Boolean(view?.renderFinalContent);
  if (hasPrefix) {
    for (const segment of view!.leadingSegments) {
      if (segment.key === "full") continue;
      blocks.push(...chatInlineTranscriptBlocks(chatInlineTranscriptParts(segment.content, all, segment)));
    }
  }
  // The steps made after its last words, before the final text (a reply with
  // no words before it, or whose transcript did not split around its final
  // text: all of them).
  const tail = !hasPrefix ? all : view?.finalSegment ? chatActivityEventsForSegment(all, view.finalSegment) : [];
  const tailBlocks = chatInlineTranscriptBlocks(tail.map((event) => ({ kind: "activity" as const, event })));
  // They continue the last block of steps, if that is what came before.
  const last = blocks[blocks.length - 1];
  const first = tailBlocks[0];
  if (last?.kind === "activity-group" && first?.kind === "activity-group") {
    last.events.push(...first.events);
    tailBlocks.shift();
  }
  blocks.push(...tailBlocks);
  return withoutQuestionBlocks(blocks, (block) => block.kind === "activity-group" ? block.events : undefined,
    (block) => block.kind === "activity" && isReplyCardEvent(block.event));
}

/**
 * The pieces of a finished reply's turn: what the computer's fold draws
 * (ChatSessionsFinishedTurn) from the same blocks. Nothing when the turn made
 * no steps and wrote no words before its final text.
 */
export function phoneWorkedOrder(
  view: ChatProcessingTranscriptView | undefined,
  events: readonly ChatAgentActivityEvent[] | undefined,
  options: { claude?: boolean } = {}
): PhoneWorkedPiece[] | undefined {
  const blocks = finishedTurnBlocks(view, events);
  if (blocks.length === 0) return undefined;
  let kept = blocks;
  let earlier = 0;
  let partial = false;
  let words = 0;
  let from = blocks.length;
  while (from > 0 && blocks.length - from < PHONE_WORKED_PIECES_MAX) {
    const block = blocks[from - 1]!;
    if (block.kind === "text") {
      if (words + block.text.length > PHONE_WORKED_WORDS_MAX) {
        // One text longer than all the phone gets: its newest part, cut at a
        // paragraph.
        if (words === 0) {
          const tail = block.text.slice(-PHONE_WORKED_WORDS_MAX);
          const cut = tail.indexOf("\n\n");
          blocks[from - 1] = { kind: "text", text: cut >= 0 && cut < tail.length / 2 ? tail.slice(cut + 2) : tail };
          partial = true;
          from -= 1;
        }
        break;
      }
      words += block.text.length;
    }
    from -= 1;
  }
  if (from > 0 || partial) {
    earlier = blocks.slice(0, from).filter((block) => block.kind === "text").length + (partial ? 1 : 0);
    kept = blocks.slice(from);
  }
  let budget = PHONE_WORKED_ROWS_MAX;
  const pieces: PhoneWorkedPiece[] = [];
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    const block = kept[index]!;
    if (block.kind === "text") {
      pieces.unshift({ words: block.text.trim() });
    } else if (block.kind === "activity") {
      pieces.unshift(phoneNotice(block.event));
    } else {
      const made = phoneSessionsActivity(block.events, { claude: options.claude });
      const rows = made?.activity ?? [];
      const rowsKept = rows.slice(rows.length - Math.min(rows.length, budget));
      budget -= rowsKept.length;
      const more = (made?.activityMore ?? 0) + rows.length - rowsKept.length;
      pieces.unshift({ steps: block.events.length, key: block.events[0]!.sequence, label: shortRow({ kind: "status", text: stepRunLabel(block.events, options.claude) }).text, rows: rowsKept, ...(more > 0 ? { more } : {}), ...madeAt(block.events[0]!) });
    }
  }
  return earlier > 0 ? [{ earlier }, ...pieces] : pieces;
}
