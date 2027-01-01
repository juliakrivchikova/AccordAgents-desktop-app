import { getChunks, uncollapseUnchanged } from "@codemirror/merge";
import { RangeSet, StateEffect, StateField, type EditorState, type Extension, type Range, type StateEffectType } from "@codemirror/state";
import { BlockType, Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutterLineClass, type DecorationSet } from "@codemirror/view";

import type { CommentedLine, FileCommentPlace } from "../../../shared/types";
import { attachCommentPlus, PLUS_IN_DIFF, PLUS_IN_FILE } from "../comments/comment-plus";
import { nearestRun } from "../comments/comment-place";
import { COMMENTED_CLASS, COMMENT_HOST_CLASS, diffRowAt, removedLinesOf, removedRowHeights } from "./editor-diff-gutter";
import { replaceLineEndings } from "./editor-text";

/** A comment in the editor: `host` holds what is drawn under its lines. */
export interface EditorComment {
  id: string;
  host: HTMLElement;
  place: FileCommentPlace;
  /** Being written: its lines are marked. */
  picked: boolean;
}

/** A line of the file, or one the change removed (`removed`, its number
 *  before the change), which stands above `line`. */
interface EditorRow {
  line: number;
  removed?: number;
}

type Rows = { from: EditorRow; to: EditorRow };

/** Where a comment stands: under a line of the file (positions, so typing
 *  moves it with its text) or under a removed one. */
interface Standing {
  comment: EditorComment;
  first?: number;
  last?: number;
  removed?: number;
}

interface CommentsState {
  /** All of them: one whose lines are not drawn now stands again once they are (the change is drawn anew as the file's language loads). */
  comments: readonly EditorComment[];
  standing: readonly Standing[];
  drag?: Rows;
  below: DecorationSet;
  gutter: RangeSet<GutterMarker>;
}

export const setEditorComments: StateEffectType<readonly EditorComment[]> = StateEffect.define<readonly EditorComment[]>();
const setDrag = StateEffect.define<Rows | undefined>();

function before(left: EditorRow, right: EditorRow): boolean {
  return left.line !== right.line ? left.line < right.line : (left.removed ?? Infinity) < (right.removed ?? Infinity);
}

/** The number of a removed line this one is now; undefined where the change no longer shows it. */
function removedStanding(state: EditorState, line: CommentedLine): number | undefined {
  const removed = removedLinesOf(state);
  return removed.find((item) => item.number === line.old && item.text === line.text)?.number
    ?? removed.filter((item) => item.text === line.text)
      .sort((left, right) => Math.abs(left.number - (line.old ?? 0)) - Math.abs(right.number - (line.old ?? 0)))[0]?.number;
}

function standingOf(state: EditorState, comment: EditorComment): Standing | undefined {
  const { lines, linesLeftOut = 0, changeOf } = comment.place;
  const last = lines[lines.length - 1];
  if (last?.kind === "removed" && linesLeftOut === 0) {
    const removed = removedStanding(state, last);
    if (removed !== undefined) return { comment, removed };
  }
  const kept = lines.filter((line) => line.kind !== "removed");
  const from = kept[0]?.new;
  if (from === undefined) return undefined;
  const { doc } = state;
  const found = nearestRun(doc.lines, (index) => doc.line(index + 1).text, kept.map(({ text }) => text), from - 1);
  // The text is gone: a comment on the file stays by its old number; one on
  // a reply's change stands where that change is shown (Review).
  if (found === undefined && changeOf) return undefined;
  const first = Math.min(found === undefined ? from : found + 1, doc.lines);
  return { comment, first: doc.line(first).from, last: doc.line(Math.min(first + kept.length - 1 + linesLeftOut, doc.lines)).from };
}

class CommentWidget extends WidgetType {
  constructor(readonly host: HTMLElement) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof CommentWidget && other.host === this.host;
  }

  override toDOM(): HTMLElement {
    return this.host;
  }
}

const pickedLine = Decoration.line({ class: COMMENTED_CLASS });
const pickedGutter = new class extends GutterMarker {
  override elementClass = COMMENTED_CLASS;
}();

/** The rows marked as picked: under the drag, and of the comments being written. */
function pickedRows(state: EditorState, value: Pick<CommentsState, "standing" | "drag">): { lines: Set<number>; removed: Set<number> } {
  const lines = new Set<number>();
  const removed = new Set<number>();
  const add = (all: readonly CommentedLine[]): void => {
    for (const line of all) {
      if (line.kind === "removed") removed.add(line.old!);
      else lines.add(line.new!);
    }
  };
  if (value.drag) add(linesBetween(state, value.drag));
  for (const { comment, first, last } of value.standing) {
    if (!comment.picked) continue;
    add(comment.place.lines.filter((line) => line.kind === "removed"));
    if (first === undefined || last === undefined) add(comment.place.lines.filter((line) => line.kind !== "removed"));
    else for (let line = state.doc.lineAt(first).number; line <= state.doc.lineAt(last).number; line += 1) lines.add(line);
  }
  return { lines, removed };
}

function drawn(state: EditorState, comments: readonly EditorComment[], standing: readonly Standing[], drag: Rows | undefined): CommentsState {
  const lines = [...pickedRows(state, { standing, drag }).lines].filter((line) => line <= state.doc.lines).sort((left, right) => left - right);
  const below = standing.flatMap(({ comment, last }): Range<Decoration>[] => last === undefined ? []
    : [Decoration.widget({ widget: new CommentWidget(comment.host), block: true, side: 1 }).range(state.doc.lineAt(last).to)]);
  return {
    comments,
    standing,
    drag,
    below: Decoration.set([...lines.map((line) => pickedLine.range(state.doc.line(line).from)), ...below], true),
    gutter: RangeSet.of(lines.map((line) => pickedGutter.range(state.doc.line(line).from)))
  };
}

const commentsField = StateField.define<CommentsState>({
  create: (state) => drawn(state, [], [], undefined),
  update(value, transaction) {
    const { state, changes } = transaction;
    let { standing, drag } = value;
    let next: readonly EditorComment[] | undefined;
    // The disk's text took the document's place: positions in it mean nothing.
    let again = transaction.reconfigured;
    for (const effect of transaction.effects) {
      if (effect.is(setEditorComments)) next = effect.value;
      if (effect.is(setDrag)) drag = effect.value;
      if (effect.is(replaceLineEndings)) again = true;
    }
    if (standing === value.standing && drag === value.drag && !next && !again && !transaction.docChanged) return value;
    if (transaction.docChanged && !again) {
      standing = standing.map((item) => (item.last === undefined ? item : { ...item, first: changes.mapPos(item.first!), last: changes.mapPos(item.last) }));
    }
    if (next || again) {
      const known = new Map(again ? [] : standing.map((item) => [item.comment.id, item]));
      standing = (next ?? value.comments).flatMap((comment) => {
        const old = known.get(comment.id);
        return old && old.comment.place === comment.place ? [{ ...old, comment }] : standingOf(state, comment) ?? [];
      });
    }
    return drawn(state, next ?? value.comments, standing, drag);
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.below),
    gutterLineClass.from(field, (value) => value.gutter)
  ]
});

/** The lines between two rows, as a comment keeps them. */
function linesBetween(state: EditorState, { from, to }: Rows): CommentedLine[] {
  const [first, last] = before(to, from) ? [to, from] : [from, to];
  const inRange = (row: EditorRow): boolean => !before(row, first) && !before(last, row);
  const removed = removedLinesOf(state);
  const onChange = getChunks(state) !== null;
  const lines: CommentedLine[] = [];
  for (let line = first.line; line <= Math.min(last.line, state.doc.lines); line += 1) {
    for (const item of removed) {
      if (item.above === line && inRange({ line, removed: item.number })) lines.push({ kind: "removed", old: item.number, text: item.text });
    }
    if (!inRange({ line })) continue;
    const { from: at, text } = state.doc.line(line);
    if (!onChange) {
      lines.push({ new: line, text });
      continue;
    }
    const row = diffRowAt(state, at);
    lines.push({ ...(row.kind === "added" ? { kind: "added" as const } : { old: row.old }), new: line, text });
  }
  return lines;
}

/**
 * Removed lines are one block of the merge view, drawn once: a comment under
 * one of them, and the marks of the picked ones, are put into that block (the
 * numbers beside it follow: removedRowHeights in editor-diff-gutter.ts).
 */
function drawInRemovedLines(view: EditorView, value: CommentsState): void {
  const under = new Map<number, HTMLElement[]>();
  for (const { comment, removed } of value.standing) {
    if (removed !== undefined) under.set(removed, [...under.get(removed) ?? [], comment.host]);
  }
  const picked = pickedRows(view.state, value).removed;
  const placed = new Set<Element>();
  for (const { number, element } of removedLinesOf(view.state, view)) {
    if (!element) continue;
    element.classList.toggle(COMMENTED_CLASS, picked.has(number));
    let after = element;
    for (const host of under.get(number) ?? []) {
      if (after.nextElementSibling !== host) after.after(host);
      placed.add(host);
      after = host;
    }
  }
  for (const host of view.contentDOM.querySelectorAll(`.cm-deletedChunk .${COMMENT_HOST_CLASS}`)) {
    if (!placed.has(host)) host.remove();
  }
  view.plugin(removedRowHeights)?.measure();
}

/** Opens the folds of unchanged lines that hide a comment's line. */
function unfold(view: EditorView, { standing }: CommentsState): void {
  const hidden = standing.flatMap(({ last }) => {
    if (last === undefined) return [];
    const block = view.lineBlockAt(last);
    const parts = Array.isArray(block.type) ? block.type : [block];
    const fold = parts.find((part) => part.type === BlockType.WidgetRange && part.from <= last && part.to >= last);
    return fold ? [fold.from] : [];
  });
  if (hidden.length > 0) view.dispatch({ effects: [...new Set(hidden)].map((from) => uncollapseUnchanged.of(from)) });
}

/** Scrolls to the lines a comment stands under, as only what is in view is drawn; false when it stands nowhere in the file as it is shown. */
export function revealComment(view: EditorView, id: string): boolean {
  const { state } = view;
  const at = state.field(commentsField, false)?.standing.find(({ comment }) => comment.id === id);
  const above = at?.removed === undefined ? undefined : removedLinesOf(state).find(({ number }) => number === at.removed)?.above;
  const position = above === undefined ? at?.last : state.doc.line(Math.min(above, state.doc.lines)).from;
  if (position === undefined) return false;
  view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });
  return true;
}

/** What the comments change outside the editor's own text, once each update is drawn. */
const commentsDrawn = EditorView.updateListener.of(({ view, startState, docChanged, viewportChanged }) => {
  const value = view.state.field(commentsField);
  const changed = value !== startState.field(commentsField, false);
  if (changed || docChanged || viewportChanged) drawInRemovedLines(view, value);
  if (changed) unfold(view, value);
});

/** What a comment's element is measured by: the editor lays its lines out again as a box grows. */
const hostSizes = ViewPlugin.fromClass(class {
  private readonly observer?: ResizeObserver;
  private seen = new Set<HTMLElement>();

  constructor(readonly view: EditorView) {
    if (typeof ResizeObserver !== "undefined") this.observer = new ResizeObserver(() => view.requestMeasure());
    this.watch();
  }

  update(): void {
    this.watch();
  }

  watch(): void {
    const hosts = new Set(this.view.state.field(commentsField).standing.map(({ comment }) => comment.host));
    for (const host of this.seen) if (!hosts.has(host)) this.observer?.unobserve(host);
    for (const host of hosts) if (!this.seen.has(host)) this.observer?.observe(host);
    this.seen = hosts;
  }

  destroy(): void {
    this.observer?.disconnect();
  }
});

function rowAt(view: EditorView, { x, y }: { x: number; y: number }): { row: EditorRow; top: number } | undefined {
  // Over the scrollbar's or a panel's place there is no row.
  if (x < view.scrollDOM.getBoundingClientRect().left) return undefined;
  const height = y - view.documentTop;
  if (height < 0) return undefined;
  const block = view.lineBlockAtHeight(height);
  const part = Array.isArray(block.type) ? block.type.find((item) => height >= item.top && height < item.bottom) : height < block.bottom ? block : undefined;
  if (!part) return undefined;
  if (part.type === BlockType.Text) return { row: { line: view.state.doc.lineAt(part.from).number }, top: view.documentTop + part.top };
  if (part.type !== BlockType.WidgetBefore) return undefined;
  const removed = removedLinesOf(view.state, view).find(({ element }) => {
    const box = element?.getBoundingClientRect();
    return box !== undefined && y >= box.top && y < box.bottom;
  });
  return removed && { row: { line: removed.above, removed: removed.number }, top: removed.element!.getBoundingClientRect().top };
}

/** The "+" of the row under the pointer, over its number. */
function commentPlus(onPick: (lines: CommentedLine[]) => void): Extension {
  return ViewPlugin.define((view) => {
    const detach = attachCommentPlus<EditorRow>(view.scrollDOM, {
      rowAt: (point) => {
        const at = rowAt(view, point);
        const old = view.dom.querySelector(".cm-diff-gutter .cm-diff-old");
        const numbers = (old ?? view.dom.querySelector(".cm-lineNumbers"))?.getBoundingClientRect();
        return at && numbers && { row: at.row, top: at.top, left: numbers.right - (old ? PLUS_IN_DIFF : PLUS_IN_FILE) };
      },
      onDrag: (range) => view.dispatch({ effects: setDrag.of(range) }),
      onPick: (range) => onPick(linesBetween(view.state, range))
    });
    return { destroy: detach };
  });
}

/** The picked lines, and the place a comment takes (the box and card are styles/views/comments.css). */
const commentsTheme = EditorView.theme({
  [`.cm-line.${COMMENTED_CLASS}, .cm-deletedLine.${COMMENTED_CLASS}, .cm-gutterElement.${COMMENTED_CLASS}, .cm-diff-cells.${COMMENTED_CLASS}`]: { backgroundColor: "var(--ui-select-bg)" },
  [`.cm-gutter:first-child .${COMMENTED_CLASS}`]: { boxShadow: "inset 2px 0 0 var(--ui-primary)" },
  // Over the numbers, which stand above the text.
  ".comment-plus": { zIndex: "201" },
  [`.${COMMENT_HOST_CLASS}`]: { padding: "6px 12px 8px 0", cursor: "default" },
  [`&.cm-changes .${COMMENT_HOST_CLASS}`]: { padding: "6px 12px 8px", backgroundColor: "var(--app-surface)" }
});

/** The comments on a file, and the way to write one. */
export function editorComments(onPick: (lines: CommentedLine[]) => void): Extension {
  return [commentsField, commentsDrawn, hostSizes, commentPlus(onPick), commentsTheme];
}
