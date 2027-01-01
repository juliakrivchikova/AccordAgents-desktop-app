import type { ChatComment, ChatCommentsRequest } from "../../../shared/types";

/** Something the User did in a paper that ⌘Z takes back. */
export type PaperStep =
  /** A lock set or taken off: what it was before, the app itself knows (userLocks.ts). */
  | { kind: "lock"; lockId: string }
  /** A comment or an answer that waits to be sent, as it was before and after. */
  | { kind: "comment"; before?: ChatComment; after?: ChatComment };

/** By the paper, newest last, while the app runs. */
const steps = new Map<string, readonly PaperStep[]>();

export const lastPaperStep = (paperId: string): PaperStep | undefined => steps.get(paperId)?.at(-1);

export const addPaperStep = (paperId: string, step: PaperStep): void => void steps.set(paperId, [...steps.get(paperId) ?? [], step]);

export const dropPaperStep = (paperId: string, taken: PaperStep): void => void steps.set(paperId, (steps.get(paperId) ?? []).filter((step) => step !== taken));

/** She did something in the paper that is not taken back: what she did before it is not either. */
export const forgetPaperSteps = (paperId: string): void => void steps.delete(paperId);

export const optionOf = ({ place }: ChatComment): string | undefined => (place.kind === "decision" ? place.option?.label : undefined);

/** By what they show: a picture saved again is the same one. */
const picturesOf = ({ images = [] }: ChatComment): string => images.map(({ id, hubBlob }) => hubBlob?.blobHash ?? id).join();

export const isSameComment = (one: ChatComment | undefined, other: ChatComment | undefined): boolean =>
  one === other || Boolean(one && other && one.id === other.id && one.to === other.to && one.text === other.text && optionOf(one) === optionOf(other) && picturesOf(one) === picturesOf(other));

/** What a change of the chat's comments was in their papers: a step of hers or, once they are sent, the end of the steps. */
export function recordComments(request: ChatCommentsRequest, before: readonly ChatComment[], now: { waiting: readonly ChatComment[]; sent: readonly ChatComment[] }): void {
  const touched = request.action === "save" ? [request.comment]
    : request.action === "remove" ? before.filter(({ id }) => id === request.id)
      : request.action === "send" ? (request.comment ? [request.comment] : before) : [];
  for (const { id, place } of touched) {
    if (!("artifactId" in place)) continue;
    const [was, is, sent] = [before, now.waiting, now.sent].map((comments) => comments.find((comment) => comment.id === id));
    if (sent) forgetPaperSteps(place.artifactId);
    else if (!isSameComment(was, is)) addPaperStep(place.artifactId, { kind: "comment", before: was, after: is });
  }
}

let underway: Promise<unknown> | undefined;

/** What she did is on its way for a moment: ⌘Z waits for it, and a second ⌘Z for the first. */
export function doing<T>(action: Promise<T>): Promise<T> {
  const all: Promise<unknown> = Promise.allSettled([underway, action]).then(() => { if (underway === all) underway = undefined; });
  underway = all;
  return action;
}

/** Resolves once nothing she did is on its way; undefined when nothing is. */
export const allDone = (): Promise<unknown> | undefined => underway;
