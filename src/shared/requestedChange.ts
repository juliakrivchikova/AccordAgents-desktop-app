import { withPieceChanged } from "./askedPiece";
import { inCodeBlock, leadingFence } from "./codeFence";
import { compareDocuments, type ComparedTexts, type DocumentComparison } from "./documentComparison";
import { documentRows, type DocumentRow, type InPlace } from "./documentRows";
import { documentWords, type WordedDocument } from "./documentWords";
import { lockedChangeCards, type AskedLock } from "./lockedChange";
import { lockedTextOf, placeOf, rangeOf } from "./lockedText";
import type { ArtifactLock, DecisionCard, Passage } from "./types";

/** What a request asks, by what its change does, and how it reads once she declined it (the User, 2027-01-02). An answer to any of them names LOCKED_CHANGE_QUESTION. */
export const REQUEST_TITLES = {
  text: { asked: "Changes to locked text requested", declined: "Changes to locked text declined" },
  removal: { asked: "Removal of locked text requested", declined: "Removal of locked text declined" },
  picture: { asked: "Change to locked picture requested", declined: "Change to locked picture declined" }
} as const satisfies Record<DocumentComparison["kind"], { asked: string; declined: string }>;

/** A change a member asks for in locked text, as two texts to compare. */
interface RequestedChange extends ComparedTexts {
  /** The texts are the whole paper, now and with the change: what changes is drawn in its place. Otherwise only the piece itself, apart from the paper. */
  isInPlace: boolean;
}

/** A change of locked text that is asked for, compared with the text as it is. */
export interface LockRequest {
  card: DecisionCard & { lock: AskedLock };
  change: ComparedTexts;
  comparison: DocumentComparison;
  /** The rows of the paper it stands for; none when its piece is written there another way now: then it stands under it. */
  place?: InPlace;
}

/** The text the requests are about, read once for all of them. */
interface Paper { content: string; document: WordedDocument; rows: readonly DocumentRow[] }

/** In a part of a block like these a line of the paper is more than the words it holds. */
const isMarked = ({ kind, placed }: DocumentRow): boolean => kind === "code" || placed.block.type === "quote";

/** The text with other lines in place of those a passage is written on; none when it begins or ends within a row, or within code or a quote. A question to the User among them goes too: a wording of locked text has none. */
function withLines({ content, document, rows }: Paper, passage: Passage, to: string): string | undefined {
  const range = rangeOf(document, passage);
  const place = range && placeOf(document, range);
  if (!place) return undefined;
  const own = rows.filter(({ kind, placed: { at, end } }) => kind !== "card" && at < place.to && end > place.from);
  const [first, last] = [own[0], own.at(-1)];
  const wordsOf = (row: DocumentRow | undefined) => row?.words.filter(({ blank }) => !blank) ?? [];
  if (!first || !last || wordsOf(first)[0]?.from !== place.from || wordsOf(last).at(-1)?.to !== place.to) return undefined;
  if ((isMarked(first) && rows[rows.indexOf(first) - 1]?.block === first.block) || (isMarked(last) && rows[rows.indexOf(last) + 1]?.block === last.block)) return undefined;
  const fence = (row: DocumentRow): number => (row.kind === "code" && row.placed.block.type === "code" ? 1 : 0);
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const changed = [...lines.slice(0, first.line - 1 - fence(first)), to, ...lines.slice(last.line + last.lines - 1 + fence(last))].join("\n");
  // Without the marks of the old lines the new ones may run into those beside them: then it is no change of this text alone.
  const now = documentRows(changed);
  const [over, under] = [rows.slice(0, rows.indexOf(first)), rows.slice(rows.indexOf(last) + 1)];
  return over.every(({ key }, index) => now[index]?.key === key) && under.every(({ key }, index) => now[now.length - under.length + index]?.key === key) ? changed : undefined;
}

function requestedChange(paper: Paper, { passage, asked: { from, to } }: AskedLock): RequestedChange {
  const { content, document } = paper;
  const text = lockedTextOf(document, passage);
  const after = from === undefined
    // A request about all of a locked text names its words, whatever they stand in.
    ? withLines(paper, passage, to) ?? withPieceChanged(content, document, { from: text, to, passage })
    // Written differently since it was asked (an item has another number now), a piece is found by its words.
    : withPieceChanged(content, document, { from, to, passage }) ?? withLines(paper, passage, to);
  if (after !== undefined) return { before: content, after, isWording: from === undefined, isInPlace: true };
  return { before: from ?? (leadingFence(to) ? inCodeBlock(text) : text), after: to, isWording: from === undefined, isInPlace: false };
}

/** Which rows of the paper its comparison takes the place of; between two of them, it stands on the side where the locked text is. */
function placeOfRequest({ place }: DocumentComparison, { from: lockedFrom }: Passage): Pick<InPlace, "from" | "to"> {
  if ("from" in place) return place;
  const [before, after] = place.between;
  const at = before && before.placed.end > lockedFrom ? before.placed.end : after?.placed.at ?? before?.placed.end ?? 0;
  return { from: at, to: at };
}

/** Every change of a paper's locked text that is asked for. */
export function lockRequests(content: string, locks: readonly ArtifactLock[] | undefined): LockRequest[] {
  const cards = lockedChangeCards(locks);
  if (cards.length === 0) return [];
  const paper: Paper = { content, document: documentWords(content), rows: documentRows(content) };
  return cards.map((card): LockRequest => {
    const lock = card.lock as AskedLock;
    const { isInPlace, ...change } = requestedChange(paper, lock);
    const comparison = compareDocuments(change, false, change.before === content && !change.isWording ? paper.rows : undefined);
    const isShown = isInPlace && comparison.places.length > 0;
    return { card: { ...card, lock }, change, comparison, ...(isShown ? { place: { id: card.id, ...placeOfRequest(comparison, lock.passage) } } : {}) };
  });
}
