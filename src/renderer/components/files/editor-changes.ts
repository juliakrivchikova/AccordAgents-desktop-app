import { Chunk, unifiedMergeView } from "@codemirror/merge";
import { RangeSetBuilder, StateField, Text, type Extension } from "@codemirror/state";
import { EditorView, GutterMarker, gutter, lineNumbers } from "@codemirror/view";

import { DELETED_LINES_SHOWN, diffGutter, diffGutterTheme } from "./editor-diff-gutter";

/** How the editor marks a reply's change against the file before it:
 *  inline (Changes: removed lines shown between the lines, unchanged runs
 *  folded) or by a bar beside each changed line (Edit). */
export type EditorChangesMode = "inline" | "gutter";

class ChangeMark extends GutterMarker {
  constructor(readonly kind: "added" | "modified" | "deleted") {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof ChangeMark && other.kind === this.kind;
  }

  override toDOM(): Node {
    const mark = document.createElement("div");
    mark.className = `cm-change-mark cm-change-${this.kind}`;
    return mark;
  }
}

const MARKS = { added: new ChangeMark("added"), modified: new ChangeMark("modified"), deleted: new ChangeMark("deleted") };

/** The lines of a chunk's text (its last newline ends the last line). */
function chunkLines(doc: Text, from: number, to: number): string[] {
  if (from >= to) return [];
  const text = doc.sliceString(from, Math.min(to, doc.length));
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/** The longest common run of lines, as pairs of indexes; past this size a chunk is marked modified throughout. */
const LINE_MATCH_LIMIT = 250_000;

function matchedLines(a: readonly string[], b: readonly string[]): Array<[number, number]> | undefined {
  if (a.length * b.length > LINE_MATCH_LIMIT) return undefined;
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i]![j] = a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return pairs;
}

/** Each changed line of a chunk (by its index in the chunk's new lines)
 *  as added, modified or (on the line after removed lines) deleted: lines
 *  are matched within the chunk, and of a run that replaced fewer lines the
 *  lines past them read as added, as a git gutter shows it. */
export function chunkLineMarks(a: readonly string[], b: readonly string[]): Map<number, ChangeMark["kind"]> {
  const marks = new Map<number, ChangeMark["kind"]>();
  const pairs = matchedLines(a, b);
  if (!pairs) {
    b.forEach((_line, index) => marks.set(index, "modified"));
    if (b.length === 0 && a.length > 0) marks.set(0, "deleted");
    return marks;
  }
  let lastA = 0;
  let lastB = 0;
  for (const [atA, atB] of [...pairs, [a.length, b.length] as [number, number]]) {
    const removed = atA - lastA;
    if (atB > lastB) {
      // As git gutters mark a hunk: as many lines changed as were removed, the rest added.
      for (let index = lastB; index < atB; index += 1) marks.set(index, index - lastB < removed ? "modified" : "added");
    } else if (removed > 0 && !marks.has(atB)) {
      marks.set(atB, "deleted");
    }
    lastA = atA + 1;
    lastB = atB + 1;
  }
  return marks;
}

/** A bar beside each line the text has changed from `original`, kept up
 *  to date while typing (as an IDE's gutter shows a file's changes). */
function changeGutter(original: string): Extension {
  const originalDoc = Text.of(original.split(/\r\n|\r|\n/));
  const chunks = StateField.define<readonly Chunk[]>({
    create: (state) => Chunk.build(originalDoc, state.doc),
    update: (value, transaction) => transaction.docChanged
      ? Chunk.updateB(value, originalDoc, transaction.state.doc, transaction.changes)
      : value
  });
  return [
    chunks,
    gutter({
      class: "cm-change-gutter",
      markers: (view) => {
        const doc = view.state.doc;
        const builder = new RangeSetBuilder<GutterMarker>();
        for (const chunk of view.state.field(chunks)) {
          const firstLine = doc.lineAt(Math.min(chunk.fromB, doc.length)).number;
          const marks = chunkLineMarks(chunkLines(originalDoc, chunk.fromA, chunk.toA), chunkLines(doc, chunk.fromB, chunk.toB));
          for (const [index, kind] of [...marks].sort(([left], [right]) => left - right)) {
            const line = doc.line(Math.min(firstLine + index, doc.lines));
            builder.add(line.from, line.from, MARKS[kind]);
          }
        }
        return builder.finish();
      }
    })
  ];
}

/** Where a reply's change to the text starts (the start of its first
 *  changed line) and the lines it removed there (shown above that line in
 *  Changes, as many as it shows), or undefined when the text is as it was. */
export function firstChange(original: string, doc: Text): { pos: number; removed: string[] } | undefined {
  const originalDoc = Text.of(original.split(/\r\n|\r|\n/));
  const chunk = Chunk.build(originalDoc, doc)[0];
  if (chunk === undefined) return undefined;
  const removed: string[] = [];
  if (chunk.fromA < chunk.toA) {
    const first = originalDoc.lineAt(chunk.fromA).number;
    const last = Math.min(originalDoc.lineAt(Math.min(chunk.endA, originalDoc.length)).number, first + DELETED_LINES_SHOWN - 1);
    for (let number = first; number <= last; number++) removed.push(originalDoc.line(number).text);
  }
  return { pos: doc.lineAt(Math.min(chunk.fromB, doc.length)).from, removed };
}

/** A file shown with a reply's change: its numbers, marks and text in the
 *  columns the approved mockups draw (2026-12-06). Long lines wrap, the
 *  number beside the line's first row, as Claude Code's own file and diff
 *  views show them; nothing is cut with "…" (the User, 2026-12-08). */
const changeColumns = EditorView.theme({
  ".cm-line, .cm-deletedLine": { paddingLeft: "0" },
  ".cm-deletedChunk": { paddingLeft: "0" },
  ".cm-gutters": { backgroundColor: "var(--app-surface)", borderRight: "none" },
  ".cm-lineNumbers .cm-gutterElement": { boxSizing: "border-box", minWidth: "40px", padding: "0 8px 0 0", fontSize: "11.5px" }
});

/** The extensions that depend on how the editor marks a change: line
 *  numbers and the change itself. Long lines always wrap. */
export function editorChanges(original: string | undefined, mode: EditorChangesMode | undefined): Extension {
  if (original === undefined || !mode) return [lineNumbers(), EditorView.lineWrapping];
  if (mode === "gutter") return [lineNumbers(), changeGutter(original), EditorView.lineWrapping, changeColumns];
  return [
    unifiedMergeView({
      original,
      gutter: false,
      // Whole lines, as the approved mockup and the desktop apps show a change (2026-12-06).
      highlightChanges: false,
      syntaxHighlightDeletions: true,
      mergeControls: false,
      deletedChunkMaxLines: DELETED_LINES_SHOWN,
      collapseUnchanged: { margin: 3, minSize: 4 }
    }),
    EditorView.editorAttributes.of({ class: "cm-changes" }),
    diffGutter(),
    diffGutterTheme,
    EditorView.lineWrapping,
    changeColumns
  ];
}

/** The change marks in the app's colors, light and dark. */
export const editorChangesTheme = EditorView.theme({
  ".cm-changedLine, .cm-inlineChangedLine": { backgroundColor: "var(--ui-diff-added-bg)" },
  ".cm-deletedChunk": { backgroundColor: "var(--ui-diff-removed-bg)", color: "var(--ui-text-2)" },
  ".cm-change-gutter": { width: "3px", marginRight: "6px" },
  ".cm-change-gutter .cm-gutterElement": { overflow: "visible" },
  ".cm-change-mark": { width: "3px", height: "100%" },
  ".cm-change-added": { backgroundColor: "var(--ui-success)" },
  // Yellow for a changed line, as the approved mockup marks it (2026-12-06).
  ".cm-change-modified": { backgroundColor: "var(--ui-warning)" },
  // A red corner on the edge where lines were removed.
  ".cm-change-deleted": {
    width: "0",
    height: "0",
    marginTop: "-4px",
    border: "4px solid transparent",
    borderLeftColor: "var(--ui-danger)"
  },
  // The fold's label is drawn by the diff gutter (editor-diff-gutter.ts); the
  // row itself only keeps its color. A long removed run keeps its own label.
  ".cm-collapsedLines": { color: "transparent", background: "var(--ui-bg-subtle)", fontSize: "12px" },
  ".cm-collapsedLines::before, .cm-collapsedLines::after": { content: "none" },
  ".cm-deletedChunk .cm-collapsedLines": { color: "var(--ui-text-3)", fontFamily: "var(--font-sans)" }
});
