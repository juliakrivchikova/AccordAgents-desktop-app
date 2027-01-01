import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState, Transaction } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap
} from "@codemirror/view";

import { CommentItem } from "../comments/comment-item";
import type { FileComments } from "../comments/use-file-comments";
import { codeHighlighter } from "./code-highlight";
import { editorChanges, editorChangesTheme, firstChange, type EditorChangesMode } from "./editor-changes";
import { editorComments, revealComment, setEditorComments } from "./editor-comments";
import { COMMENT_HOST_CLASS } from "./editor-diff-gutter";
import { editorLineEndings, editorText, replaceLineEndings } from "./editor-text";

/** Marks a change that came from the disk, not from typing. */
const externalUpdate = Annotation.define<boolean>();

/** Rows of the file left above a reply's change when the editor goes to it, as the mockup shows it (2026-12-06). */
const ROWS_ABOVE_CHANGE = 10;

/**
 * Colors come from the app's theme variables, so light and dark both read
 * well; CodeMirror's own light defaults are not used.
 */
const editorTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--ui-code-font-size)", backgroundColor: "var(--app-surface)", color: "var(--app-text)" },
  // 20px rows at the default 12.5px, as the approved mockups draw them (2026-12-06); they grow with Appearance's text size.
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--app-code-cursor)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--app-code-cursor)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--app-code-selection)" },
  ".cm-gutters": { backgroundColor: "var(--app-surface-subtle)", color: "var(--app-muted)", borderRight: "1px solid var(--app-border)" },
  ".cm-activeLine": { backgroundColor: "var(--app-surface-subtle)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--app-surface-subtle)" },
  "&.cm-focused": { outline: "none", boxShadow: "var(--focus-ring)" },
  ".cm-searchMatch": { backgroundColor: "var(--app-accent-soft)", outline: "1px solid var(--app-accent-border)" },
  ".cm-selectionMatch": { backgroundColor: "var(--app-accent-soft)" },
  ".cm-panels": { backgroundColor: "var(--app-surface-subtle)", color: "var(--app-text)", borderBottom: "1px solid var(--app-border)" },
  ".cm-textfield": {
    backgroundColor: "var(--app-surface)",
    color: "var(--app-text)",
    border: "1px solid var(--app-border)",
    borderRadius: "4px"
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--app-surface)",
    color: "var(--app-text)",
    border: "1px solid var(--app-border)",
    borderRadius: "4px"
  },
  ".cm-panel button[name=close]": { color: "var(--app-muted)" }
});

/**
 * The panel's text editor: line numbers, syntax highlighting chosen by the file
 * name, search (Cmd+F), Cmd+S to save at once, and the line a link points at.
 * The document is owned outside: `text` replaces it only when it is not the
 * text the editor itself last reported (the file changed on disk). Given the
 * file before a reply's change (`original`), it marks the change (`changes`).
 * The User's comments stand under their lines (`comments`).
 */
export default function CodeEditor(props: {
  text: string;
  filename: string;
  readOnly: boolean;
  line?: number;
  column?: number;
  onChange?: (text: string) => void;
  onSave?: () => void;
  original?: string;
  changes?: EditorChangesMode;
  comments?: FileComments;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageSlot = useRef(new Compartment());
  const readOnlySlot = useRef(new Compartment());
  const changesSlot = useRef(new Compartment());
  const lastEmitted = useRef(props.text);
  const commentsSlot = useRef(new Compartment());
  const handlers = useRef({ onChange: props.onChange, onSave: props.onSave, startComment: props.comments?.start });
  handlers.current = { onChange: props.onChange, onSave: props.onSave, startComment: props.comments?.start };
  const { comments } = props;
  const commentable = comments !== undefined;
  // Each comment's element stays the same while it is here, so what is typed in it stays in focus.
  const hosts = useRef(new Map<string, HTMLElement>());
  const placed = useMemo(() => (comments?.items ?? []).map(({ id, place, draft }) => {
    let host = hosts.current.get(id);
    if (!host) {
      host = document.createElement("div");
      host.className = COMMENT_HOST_CLASS;
      hosts.current.set(id, host);
    }
    return { id, host, place, picked: draft !== undefined };
  }), [comments?.items]);
  // The User (or a link) has put the cursor somewhere: switching between
  // Changes and Edit keeps it in view instead of going to the change.
  const cursorPlaced = useRef(false);
  const shownChange = useRef({ original: props.original, changes: props.changes });
  shownChange.current = { original: props.original, changes: props.changes };

  // The editor and its comments are there before a comment's own field takes the focus.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    lastEmitted.current = props.text;
    cursorPlaced.current = false;
    const state = EditorState.create({
      doc: props.text,
      extensions: [
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        search({ top: true }),
        highlightSelectionMatches(),
        syntaxHighlighting(codeHighlighter),
        // Saves write back each line's own ending: a CRLF file stays CRLF.
        editorLineEndings(props.text),
        languageSlot.current.of([]),
        readOnlySlot.current.of([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
        changesSlot.current.of(editorChanges(props.original, props.changes)),
        commentsSlot.current.of([]),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => { handlers.current.onSave?.(); return true; } },
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap
        ]),
        EditorView.updateListener.of((update) => {
          if (update.transactions.some((transaction) => transaction.selection && !transaction.annotation(externalUpdate))) {
            cursorPlaced.current = true;
          }
          if (update.docChanged && update.transactions.some((transaction) => !transaction.annotation(externalUpdate))) {
            const text = editorText(update.state);
            lastEmitted.current = text;
            handlers.current.onChange?.(text);
          }
        }),
        editorTheme,
        editorChangesTheme
      ]
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Created once per file; later text arrives through the effect below.
  }, [props.filename]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !commentable) return undefined;
    view.dispatch({ effects: commentsSlot.current.reconfigure(editorComments((lines) => handlers.current.startComment?.(lines))) });
    return () => view.dispatch({ effects: commentsSlot.current.reconfigure([]) });
  }, [props.filename, commentable]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !commentable) return;
    view.dispatch({ effects: setEditorComments.of(placed) });
    for (const id of hosts.current.keys()) if (!placed.some((item) => item.id === id)) hosts.current.delete(id);
  }, [props.filename, commentable, placed]);

  // Highlighting for the file's language, loaded on demand.
  useEffect(() => {
    let cancelled = false;
    const description = LanguageDescription.matchFilename(languages, props.filename);
    if (!description) return undefined;
    void description.load().then((support) => {
      const view = viewRef.current;
      if (cancelled || !view) return;
      const { original, changes } = shownChange.current;
      if (changes !== "inline" || original === undefined) {
        view.dispatch({ effects: languageSlot.current.reconfigure(support) });
        return;
      }
      // The merge view draws removed lines once, in the colors known then:
      // build it again so they come in the file's language too.
      const scrollTop = view.scrollDOM.scrollTop;
      view.dispatch({ effects: [languageSlot.current.reconfigure(support), changesSlot.current.reconfigure([])] });
      view.dispatch({ effects: changesSlot.current.reconfigure(editorChanges(original, changes)) });
      view.scrollDOM.scrollTop = scrollTop;
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [props.filename]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlySlot.current.reconfigure([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)])
    });
  }, [props.readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: changesSlot.current.reconfigure(editorChanges(props.original, props.changes)) });
    // A reply's change opens at it, in Changes and in Edit; once the User
    // has put the cursor somewhere, switching keeps that place. A link's line wins.
    if (!props.changes || props.original === undefined || props.line) return;
    if (cursorPlaced.current) {
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }) });
      return;
    }
    const change = firstChange(props.original, view.state.doc);
    if (!change) return;
    // Changes shows the removed lines above the change's first line: they
    // come into view first, then as many rows above them as fit. Long lines
    // wrap, so their rows are counted at the editor's width, and the editor
    // goes to the end of the line above them: their first row is in view
    // however many rows they take.
    const lineHeight = view.defaultLineHeight;
    const removed = props.changes === "inline" ? change.removed : [];
    const charsPerRow = Math.max(1, Math.floor(view.contentDOM.clientWidth / view.defaultCharacterWidth));
    const removedRows = removed.reduce((rows, text) => rows + Math.max(1, Math.ceil(text.length / charsPerRow)), 0);
    const pageRows = Math.floor(view.scrollDOM.clientHeight / lineHeight);
    const rowsAbove = Math.min(ROWS_ABOVE_CHANGE, pageRows - removedRows - 3);
    const line = view.state.doc.lineAt(change.pos);
    const effect = removed.length > 0 && line.number > 1
      ? EditorView.scrollIntoView(view.state.doc.line(line.number - 1).to, { y: "start", yMargin: Math.max(0, rowsAbove - 1) * lineHeight })
      : EditorView.scrollIntoView(change.pos, { y: "start", yMargin: (removedRows + Math.max(0, rowsAbove)) * lineHeight });
    view.dispatch({ effects: effect });
  }, [props.original, props.changes]);

  // The file changed on disk (or was taken from the disk): show it, keeping the
  // scroll. Not an undoable step: Cmd+Z must not bring back what the disk replaced.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || props.text === lastEmitted.current) return;
    lastEmitted.current = props.text;
    if (editorText(view.state) === props.text) return;
    const scrollTop = view.scrollDOM.scrollTop;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: props.text },
      effects: replaceLineEndings.of(props.text),
      annotations: [externalUpdate.of(true), Transaction.addToHistory.of(false)]
    });
    view.scrollDOM.scrollTop = scrollTop;
  }, [props.text]);

  // The line a link points at.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !props.line) return;
    const lineNumber = Math.min(Math.max(1, props.line), view.state.doc.lines);
    const line = view.state.doc.line(lineNumber);
    const column = props.column ? Math.min(Math.max(1, props.column), line.length + 1) - 1 : 0;
    view.dispatch({
      selection: EditorSelection.single(line.from + column),
      effects: EditorView.scrollIntoView(line.from, { y: "center" })
    });
  }, [props.line, props.column, props.filename]);

  return (
    <>
      {/* Edits outlive the editor (file-edit-buffers.ts); the rest typed in it is a search. */}
      <div ref={hostRef} className="file-code-editor" data-testid="file-code-editor" data-kept="" />
      {comments && placed.map(({ id, host }, index) => createPortal(
        <CommentItem item={comments.items[index]!} comments={comments} reveal={() => viewRef.current !== null && revealComment(viewRef.current, id)} />, host, id
      ))}
    </>
  );
}
