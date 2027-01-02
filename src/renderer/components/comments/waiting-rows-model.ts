import type { AwaitingPaper } from "../../../shared/awaitingItems";
import { batchKey, isDecisionComment, ON_FILES } from "../../../shared/chatComments";
import type { ArtifactSummary, ChatComment, DecisionComment, SentComment } from "../../../shared/types";

/** One line above the composer: a paper that asks the User or that she wrote on, or her comments on files and replies. */
export interface WaitingRow {
  /** What its button sends (batchKey). */
  key: string;
  paper?: { artifactId: string; name: string; conversationId?: string };
  /** Its questions that wait for her, and how many of them have an answer that is not sent. A paper that keeps her
   *  answers itself counts every one that is not sent here, a changed decision too ("1 of 1 answered"). */
  open: number;
  answered: number;
  /** Since when they wait. */
  askedAt?: string;
  /** What else of hers is not sent: comments, and answers that change a decision. */
  comments: number;
  answers: number;
  /** On a task: it waits for her signature. */
  signs?: true;
}

export const hasUnsent = ({ answered, comments, answers }: WaitingRow): boolean => answered + comments + answers > 0;

type Papers = ReadonlyMap<string, Pick<ArtifactSummary, "name" | "openDecisionIds" | "paper" | "archivedAt"> & Partial<Pick<ArtifactSummary, "createdAt">>>;

/** The lines, the papers that ask first and what is on files and replies last. `waiting`: her batch, `sent`: what went out of it, which the cards of the task may not know yet,
 *  `underway`: answers in a message that the papers still count as not sent (ChatCommentsView). */
export function waitingRows(asked: readonly AwaitingPaper[], waiting: readonly ChatComment[], sent: readonly SentComment[], papers: Papers | undefined, underway: readonly DecisionComment[] = []): WaitingRow[] {
  const paperOf = ({ place }: ChatComment): { artifactId: string; name: string } | undefined => (place.kind === "file" || place.kind === "reply" ? undefined : place);
  const paperRow = (artifactId: string): WaitingRow => {
    const ask = asked.find((paper) => paper.artifactId === artifactId);
    const questions = ask?.questions.filter(({ decisionId, askedAt }) =>
      !sent.some((comment) => isDecisionComment(comment) && comment.place.artifactId === artifactId && comment.place.decisionId === decisionId && comment.createdAt > askedAt));
    const own = waiting.filter((comment) => paperOf(comment)?.artifactId === artifactId);
    const answers = own.filter(isDecisionComment);
    const known = papers?.get(artifactId);
    const asks = questions?.map(({ decisionId }) => decisionId) ?? known?.openDecisionIds ?? [];
    const open = known?.paper ? [...new Set([...asks, ...answers.map(({ place }) => place.decisionId)])] : asks;
    // Counted by the paper, and not read here (yet); an archived one sends none. The cards of a task count them among what it asks.
    const counted = (known?.archivedAt ? 0 : known?.paper?.unsentAnswers ?? 0) - underway.filter(({ place }) => place.artifactId === artifactId).length;
    const unread = Math.max(0, counted - answers.length);
    const answered = open.filter((id) => answers.some(({ place }) => place.decisionId === id)).length + unread;
    return {
      key: artifactId, open: questions ? Math.max(open.length, answered) : open.length + unread, answered, askedAt: questions?.[0]?.askedAt, comments: own.length - answers.length, answers: answers.length + unread - answered,
      paper: { artifactId, name: known?.name ?? ask?.name ?? paperOf(own[0]!)!.name }
    };
  };
  // Hers keep their order, whatever she writes next and whichever is read first: each line has a button of its own.
  const since = (artifactId: string): string => papers?.get(artifactId)?.createdAt ?? "";
  const hers = waiting.flatMap((comment) => paperOf(comment)?.artifactId ?? []).sort((one, other) => since(one).localeCompare(since(other)));
  const ids = new Set([...asked.map(({ artifactId }) => artifactId), ...hers]);
  const others = waiting.filter(({ place }) => batchKey(place) === ON_FILES).length;
  return [
    ...[...ids].map(paperRow).filter((row) => row.open > 0 || hasUnsent(row)),
    ...(others ? [{ key: ON_FILES, open: 0, answered: 0, comments: others, answers: 0 }] : [])
  ];
}
