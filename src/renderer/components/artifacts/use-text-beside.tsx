import { useCallback, useContext, useMemo, type ReactNode } from "react";

import type { Side } from "@/components/content/comparison-cell";
import type { MarkdownParts } from "@/components/content/markdown";
import type { MarkdownBox, MarkdownMark, MarkdownNotes } from "@/components/content/markdown-notes";
import { answerText } from "../../../shared/decisionCards";
import type { DocumentChange } from "../../../shared/documentChanges";
import type { ComparedRow } from "../../../shared/documentComparison";
import type { DocumentRow } from "../../../shared/documentRows";
import { documentText, locatePassage } from "../../../shared/documentText";
import type { ArtifactCommentPlace } from "../../../shared/types";
import { t } from "../../lib/i18n";
import { PictureActionsContext } from "../comments/commentable-picture";
import type { UnderText } from "../comments/under-text";
import type { PlacedComment } from "../comments/use-placed-comments";
import { CHANGE_STOP } from "./artifact-changes";
import type { ReadText } from "./artifact-detail-loader";
import { FoldedLine } from "./artifact-locks";
import { ReadQuestion } from "./decision-card";
import type { PaperTextId } from "./paper-memory";

/** The earlier text a paper's own stands beside (ComparedText), and the rows of both. */
export interface TextBeside extends ReadText {
  id: PaperTextId;
  rows: readonly ComparedRow[];
}

/** Its version, which alone can be commented on: not a proposal, or a Draft as it was. */
export const versionBeside = (beside: TextBeside | undefined): number | undefined =>
  beside?.id.startsWith("version:") ? Number(beside.id.slice("version:".length)) : undefined;

interface BesideArgs {
  beside: TextBeside | undefined;
  parts: MarkdownParts;
  changes: readonly DocumentChange[];
  /** The change Next stopped at. */
  current: string | undefined;
  /** All there are on the paper. */
  comments: readonly PlacedComment<ArtifactCommentPlace>[];
  drawComment: (item: PlacedComment<ArtifactCommentPlace>) => ReactNode;
}

export interface BesideText {
  /** Written on this version: they stand under its words, and not under those of the paper's own. */
  comments: ReadonlySet<string>;
  under: UnderText[];
  /** Where those stand in the paper's own text, across from them: what it has there is not folded away. */
  across: readonly { from: number; to: number }[];
  marks: Record<Side, readonly MarkdownMark[]>;
  parts: Record<Side, MarkdownParts>;
  foldedBefore: (rows: readonly DocumentRow[], box: MarkdownBox) => ReactNode;
}

/** A picture of the earlier text: one of its version takes a comment, and one of a text that is no version nothing. */
const EarlierPicture = ({ isVersion, children }: { isVersion: boolean; children: ReactNode }): JSX.Element => {
  const actionsOf = useContext(PictureActionsContext);
  return <PictureActionsContext.Provider value={isVersion && actionsOf ? (picture) => actionsOf({ ...picture, isBefore: true }) : undefined}>{children}</PictureActionsContext.Provider>;
};

const NO_NOTES: Pick<MarkdownNotes, "boxes" | "removed"> = { boxes: [], removed: [] };

/** What stands on the earlier text, and where each change is in the two. */
export function useTextBeside({ beside, parts, changes, current, comments, drawComment }: BesideArgs): BesideText | undefined {
  const text = useMemo(() => (beside ? documentText(beside.content).text : ""), [beside?.content]);
  const version = versionBeside(beside);
  const places = useMemo(() => {
    const marks: Record<Side, MarkdownMark[]> = { before: [], after: [] };
    changes.forEach(({ from, to, removed }, index) => {
      const id = `${CHANGE_STOP}${index}`;
      const className = `compared-change${id === current ? " is-current" : ""}`;
      if (to > from) marks.after.push({ id, from, to, className });
      if (removed) marks.before.push({ id, ...removed.was, className });
    });
    return marks;
  }, [changes, current]);
  const decisions = beside?.decisions;
  const sides = useMemo((): Record<Side, MarkdownParts> => ({
    after: parts,
    before: {
      ...parts,
      card: (card) => {
        const answer = decisions?.find(({ id }) => id === card.id)?.answer;
        return <ReadQuestion card={card} chosen={answer?.option} state={answer && t("You chose «{answer}»", { answer: answerText(answer) })} />;
      },
      piece: (piece, place) => (piece.type === "picture" ? <EarlierPicture isVersion={version !== undefined}>{parts.piece(piece, place)}</EarlierPicture> : parts.piece(piece, place))
    }
  }), [parts, decisions, version]);
  const foldedBefore = useCallback((rows: readonly DocumentRow[], box: MarkdownBox) => <FoldedBefore rows={rows} text={text} box={box} />, [text]);
  if (!beside) return undefined;
  const { rows } = beside;
  const own = comments.flatMap((item) => {
    const { found, from, to } = item.place.version === version ? locatePassage(text, item.place.passage) : { found: false, from: 0, to: 0 };
    return found ? [{ item, from, to }] : [];
  });
  return {
    comments: new Set(own.map(({ item }) => item.id)),
    under: own.map(({ item, to }) => ({ id: item.id, at: to, node: drawComment(item) })),
    across: own.flatMap(({ from, to }) => {
      const beside = rows.flatMap(({ before, after }) => (before && after && before.placed.at <= to && before.placed.end >= from ? after.placed : []));
      return beside.length ? [{ from: beside[0]!.at, to: beside.at(-1)!.end }] : [];
    }),
    marks: { after: places.after, before: [...places.before, ...own.map(({ item: { id }, from, to }): MarkdownMark => ({ id, from, to, className: "commented-text" }))] },
    parts: sides, foldedBefore
  };
}

/** The notes of the earlier text: nothing in it is locked or changed. */
export const notesBeside = ({ marks, under }: BesideText, { drawUnder, drawIn }: Pick<MarkdownNotes, "drawUnder" | "drawIn">): MarkdownNotes =>
  ({ ...NO_NOTES, marks: marks.before, under: under.map(({ id, at }) => ({ id, at })), drawUnder, drawIn });

const BEGINS_MAX = 200;

/** Beside folded text: what the earlier one has there, in one line that opens both. */
const FoldedBefore = ({ rows, text, box }: { rows: readonly DocumentRow[]; text: string; box: MarkdownBox }): JSX.Element => {
  const { at, end } = rows[0]!.placed;
  return <FoldedLine begins={text.slice(at, Math.min(end, at + BEGINS_MAX)).replace(/\s+/g, " ").trim()} paragraphs={rows.filter(({ kind }) => kind !== "heading").length} onPress={() => box.onOpen?.()} />;
};
