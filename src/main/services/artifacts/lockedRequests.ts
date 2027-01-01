import { randomUUID } from "node:crypto";
import type { ArtifactLock, ArtifactResult, AskLockedChangeRequest } from "../../../shared/types";
import { pieceOfLock, withoutAsks } from "../../../shared/askedPiece";
import { decisionCards, decisionCardsProblem } from "../../../shared/decisionCards";
import { askedLocks, askedWording, isUnanswered } from "../../../shared/lockedChange";
import { wordingChange } from "../../../shared/lockedText";
import type { ArtifactRecord } from "../artifactStore";
import { fail, invalid, ok } from "./results";

/** What a member may ask for: the User reads it on a card. */
const [WORDING_MAX, WHY_MAX] = [8_000, 1_000];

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
  const why = trimmed(request.why);
  if (why.length > WHY_MAX) return invalid(`Keep reason within ${WHY_MAX} characters.`);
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

/** A request about all of a locked text, as programs before requests about pieces ask. */
function wholeAsked(record: ArtifactRecord, content: string, request: AskLockedChangeRequest, asked: Asked): ArtifactResult<ArtifactLock[]> {
  const locks = record.locks!;
  const lock = locks.find(({ id }) => id === request.lockId);
  if (!lock) return unknownLock(record, request.lockId);
  const to = trimmed(request.to);
  if (!to) return invalid("Pass newText: the whole locked text as it would read after the change. To ask no more, pass withdraw: true.");
  if (to.length > WORDING_MAX) return invalid(`Keep newText within ${WORDING_MAX} characters.`);
  if (decisionCardsProblem(to) || decisionCards(to).length > 0) return invalid("A question to the User cannot stand in locked text: leave it out of newText.");
  const wording = askedWording(content, lock, to);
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
  const open = new Set(requests.filter((lock) => isUnanswered(lock, record.decisions)).map(({ asked }) => asked.id));
  if (open.size === 0) return fail({ code: "decision_made", message: "The User has answered this request: her decision stays." });
  return ok(locks.map((lock) => withAsks(lock.asked && open.has(lock.asked.id) ? withoutAsked(lock) : lock, (lock.asks ?? []).filter(({ id }) => !open.has(id)))));
}

const unknownLock = (record: ArtifactRecord, lockId: unknown): ArtifactResult<never> =>
  invalid(`"${record.name}" has no locked text with the id "${String(lockId)}". Read it again: lockedText names each with its id.`);
