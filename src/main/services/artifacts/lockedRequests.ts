import { randomUUID } from "node:crypto";
import type { ArtifactLock, ArtifactResult, AskLockedChangeRequest, PaperEdit, Passage } from "../../../shared/types";
import { pieceOfLock, withoutAsks } from "../../../shared/askedPiece";
import { decisionCards, decisionCardsProblem } from "../../../shared/decisionCards";
import { askedLocks, askedWording, isUnsettled } from "../../../shared/lockedChange";
import { wordingChange } from "../../../shared/lockedText";
import type { ArtifactRecord } from "../artifactStore";
import { fail, invalid, ok } from "./results";

/** What a member may ask for: the User reads it on a card. */
const [WORDING_MAX, WHY_MAX] = [8_000, 1_000];

const LONG_WHY = `Keep reason within ${WHY_MAX} characters.`;
/** How many pieces one call asks about: each is a card she reads. */
const PIECES_MAX = 20;

const trimmed = (text: unknown): string => (typeof text === "string" ? text.trim() : "");

const withoutAsked = ({ asked: _asked, ...lock }: ArtifactLock): ArtifactLock => lock;
const withAsks = (lock: ArtifactLock, asks: NonNullable<ArtifactLock["asks"]>): ArtifactLock => ({ ...withoutAsks(lock), ...(asks.length ? { asks } : {}) });

/** The locks of a paper once a member asks the User to change one of them, or a piece of it, or takes that back; nothing when they stay as they are. */
export function locksAsked(
  record: ArtifactRecord, content: string, request: AskLockedChangeRequest, asker: { by: string; at: string }
): ArtifactResult<ArtifactLock[] | undefined> {
  const locks = record.locks ?? [];
  if (locks.length === 0) return invalid(`"${record.name}" has no locked text now: change it with a new version.`);
  if (request.withdraw === true) return withdrawn(record, request);
  if (request.pieces !== undefined) return piecesAsked(locks, content, request.pieces, asker);
  const why = trimmed(request.why);
  if (why.length > WHY_MAX) return invalid(LONG_WHY);
  const asked = { id: randomUUID(), ...(why ? { why } : {}), ...asker };
  return request.piece ? pieceAsked(locks, content, request.piece, asked) : wholeAsked(record, content, request, asked);
}

type Asked = Pick<NonNullable<ArtifactLock["asked"]>, "id" | "why" | "by" | "at">;

/** A request about a piece. What was asked about the same words, or about all of the text, is asked no more: the new wording stands instead. */
function pieceAsked(locks: readonly ArtifactLock[], content: string, { oldText, newText }: NonNullable<AskLockedChangeRequest["piece"]>, asked: Asked): ArtifactResult<ArtifactLock[]> {
  if (typeof oldText !== "string" || typeof newText !== "string") return invalid("Pass oldText (the locked words as they are written) and newText (what comes in their place).");
  if (oldText.length > WORDING_MAX || newText.length > WORDING_MAX) return invalid(`Keep oldText and newText within ${WORDING_MAX} characters each: ask for the words that change, not for all of the text.`);
  const found = pieceOfLock(content, locks, { oldText, newText });
  if ("problem" in found) return invalid(found.problem);
  const { lock, passage, others } = found;
  return ok(locks.map((one) => (one === lock ? withAsks(withoutAsked(one), [...others, { ...asked, from: oldText, to: newText, passage }]) : one)));
}

/** Several requests at once, each about a piece of its own: all of them, or none with what is wrong with each. */
function piecesAsked(locks: readonly ArtifactLock[], content: string, pieces: NonNullable<AskLockedChangeRequest["pieces"]>, asker: Pick<Asked, "by" | "at">): ArtifactResult<ArtifactLock[]> {
  if (!Array.isArray(pieces) || pieces.length === 0 || pieces.length > PIECES_MAX) return invalid(`edits is a list of 1 to ${PIECES_MAX} pieces, each with oldText and newText.`);
  const problems: string[] = [];
  const places: { number: number; from: number; to: number }[] = [];
  let asked = [...locks];
  pieces.forEach((piece, index) => {
    const number = index + 1;
    const why = trimmed(piece?.why);
    const one = why.length > WHY_MAX ? invalid<ArtifactLock[]>(LONG_WHY)
      : pieceAsked(asked, content, piece ?? {} as PaperEdit, { id: randomUUID(), ...(why ? { why } : {}), ...asker });
    if (!one.ok) {
      problems.push(`- Edit ${number}: ${one.error.message}`);
      return;
    }
    asked = one.value;
    const from = content.indexOf(piece.oldText);
    places.push({ number, from, to: from + piece.oldText.length });
  });
  places.sort((one, other) => one.from - other.from).forEach((place, index) => {
    const before = places[index - 1];
    if (before && before.to > place.from) problems.push(`- Edits ${before.number} and ${place.number} change the same text: make them one edit.`);
  });
  return problems.length ? invalid(`Nothing was asked. These edits cannot be asked about:\n${problems.join("\n")}`) : ok(asked);
}

/** A request about all of a locked text, as programs before requests about pieces ask. */
function wholeAsked(record: ArtifactRecord, content: string, request: AskLockedChangeRequest, asked: Asked): ArtifactResult<ArtifactLock[]> {
  const locks = record.locks!;
  const lock = locks.find(({ id }) => id === request.lockId);
  if (!lock) return unknownLock(record, request.lockId);
  const to = trimmed(request.to);
  if (!to) return invalid("Pass newText: the whole locked text as it would read after the change. To ask no more, pass withdraw: true.");
  if (to.length > WORDING_MAX) return invalid(`Keep newText within ${WORDING_MAX} characters.`);
  const wording = askedWording(content, lock, to);
  if (decisionCardsProblem(wording) || decisionCards(wording).length > 0) return invalid("A question to the User cannot stand in locked text: leave it out of newText.");
  if (!wordingChange(content, lock.passage, wording).some(({ kind }) => kind)) return invalid("newText reads the same as the locked text: there is nothing to ask for.");
  return ok(locks.map((one) => (one === lock ? { ...withoutAsks(one), asked: { ...asked, to: wording } } : one)));
}

/** What is asked about a lock, or one request of its, is asked no more, as long as she has not answered it. */
function withdrawn(record: ArtifactRecord, { lockId, askedId }: AskLockedChangeRequest): ArtifactResult<ArtifactLock[] | undefined> {
  const locks = record.locks!;
  const requests = askedLocks(locks).filter((lock) => (askedId ? lock.asked.id === askedId : lock.id === lockId));
  if (requests.length === 0) {
    return askedId ? invalid(`"${record.name}" has no request with the id "${askedId}". Read it again: lockedText names what is asked about each locked text.`)
      : locks.some(({ id }) => id === lockId) ? ok(undefined) : unknownLock(record, lockId);
  }
  const open = new Set(requests.filter((lock) => isUnsettled(lock, record.decisions)).map(({ asked }) => asked.id));
  if (open.size === 0) return fail({ code: "decision_made", message: "The User has answered this request: her decision stays." });
  return ok(locks.map((lock) => withAsks(lock.asked && open.has(lock.asked.id) ? withoutAsked(lock) : lock, (lock.asks ?? []).filter(({ id }) => !open.has(id)))));
}

const unknownLock = (record: ArtifactRecord, lockId: unknown): ArtifactResult<never> =>
  invalid(`"${record.name}" has no locked text with the id "${String(lockId)}". Read it again: lockedText names each with its id.`);

export const meets = (one: Pick<Passage, "from" | "to">, other: Pick<Passage, "from" | "to">): boolean => one.from < other.to && one.to > other.from;

/**
 * A lock as it stands again (⌘Z) in the place of `there`, the locks on its
 * text now. The requests about its pieces that they still hold are its own
 * again. One that went with the words she unlocked stands again too, with the
 * answer she has not sent yet (that names it by its id), unless other words
 * were asked for in the same place since.
 */
export function standingAgain(lock: ArtifactLock, there: readonly ArtifactLock[]): ArtifactLock {
  const isIn = (inner: Passage, outer: Passage): boolean => inner.from >= outer.from && inner.to <= outer.to;
  const kept = there.flatMap(({ asks }) => asks ?? []).filter(({ passage }) => isIn(passage, lock.passage));
  const gone = (lock.asks ?? []).filter(({ passage }) => !there.some((one) => isIn(passage, one.passage)) && !kept.some((ask) => meets(passage, ask.passage)));
  const asks = [...kept, ...gone];
  return asks.length ? withAsks(withoutAsked(lock), asks) : withoutAsks(lock);
}
