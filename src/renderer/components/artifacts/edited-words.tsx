import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import type { WordsRun } from "../../../shared/types";
import { retyped, wordsOfRuns } from "../../../shared/wordsEdit";
import { t, useLocale } from "../../lib/i18n";
import { typeText } from "../../lib/insert-text";
import { pressesLetter } from "../../lib/pressed-letter";
import { CopyButton } from "../primitives";
import type { WordsEdit } from "./use-words-edit";
import { caretIn, drawWords, oneLine, putCaret, type Caret } from "./words-field";

/** The bar under the words: so far below them, and past the right edge of their paragraph (the approved mockup, 2027-01-01). */
const [UNDER, PAST] = [12, 11];

interface EditedWordsProps {
  edit: WordsEdit & Required<Pick<WordsEdit, "field">>;
  /** Stands in the line, in the place of the words. */
  host: HTMLElement;
  /** What the bar is placed in. */
  area: RefObject<HTMLElement>;
  onType: (runs: WordsRun[]) => void;
  onSave: () => void;
  onCancel: () => void;
}

/** Where a stroke of typing began: ⌘Z takes a whole one back. */
interface Step { runs: readonly WordsRun[]; caret: Caret }

/** The words the User is changing, in their place in the line, with Cancel and Save under them. */
export const EditedWordsField = ({ edit: { runs, field: { letters }, isChanged, isSaving, isNew, called }, host, area, onType, onSave, onCancel }: EditedWordsProps): JSX.Element => {
  useLocale();
  const field = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const now = useRef(runs);
  now.current = runs;
  const caret = useRef<Caret>({ from: 0, to: 0 });
  const steps = useRef<{ past: Step[]; next: Step[]; stroke?: string }>({ past: [], next: [] });
  const isComposing = useRef(false);
  const hadFocus = field.current !== null && document.activeElement === field.current;

  const read = (stroke: string): void => {
    const { current } = field;
    if (!current || isComposing.current) return;
    const [before, after] = [caret.current, caretIn(current)];
    const typed = retyped(now.current, current.textContent ?? "", after?.to ?? 0);
    const isOneStroke = stroke !== "" && stroke === steps.current.stroke;
    if (!isOneStroke) steps.current.past.push({ runs: now.current, caret: before });
    steps.current = { ...steps.current, next: [], stroke };
    caret.current = after ?? before;
    now.current = typed;
    onType(typed);
  };
  const stepTo = (taken: Step[], left: Step[]): void => {
    const step = taken.pop();
    steps.current.stroke = undefined;
    if (!step) return;
    left.push({ runs: now.current, caret: caret.current });
    caret.current = step.caret;
    now.current = step.runs;
    onType([...step.runs]);
  };

  // Drawn by hand: the browser moves and takes out nodes in it itself.
  useLayoutEffect(() => {
    const { current } = field;
    if (!current || isComposing.current) return;
    drawWords(current, runs, letters);
    if (!hadFocus || isSaving) return;
    if (document.activeElement !== current) current.focus({ preventScroll: true });
    const here = caretIn(current);
    if (here?.from !== caret.current.from || here.to !== caret.current.to) putCaret(current, caret.current);
  });

  useLayoutEffect(() => {
    if (!isNew && called === 0) return;
    const { current } = field;
    current?.focus({ preventScroll: true });
    if (current && called === 0) putCaret(current, caret.current = { from: 0, to: wordsOfRuns(runs).length });
  }, [called]);

  // Her finger is asked for meanwhile; refused, she goes on where she was, unless she went elsewhere.
  const wasSaving = useRef(false);
  useLayoutEffect(() => {
    const isElsewhere = document.activeElement !== document.body && document.activeElement !== field.current;
    if (wasSaving.current && !isSaving && !isElsewhere && field.current) {
      field.current.focus({ preventScroll: true });
      putCaret(field.current, caret.current);
    }
    wasSaving.current = isSaving;
  }, [isSaving]);

  useEffect(() => {
    const { current } = field;
    if (!current) return undefined;
    // React's own "beforeinput" says nothing of what is done.
    const before = (event: InputEvent): void => {
      if (/^(insertParagraph|insertLineBreak|insertFromDrop|format)/.test(event.inputType)) event.preventDefault();
    };
    const moved = (): void => {
      const here = isComposing.current ? undefined : caretIn(current);
      if (!here || (here.from === caret.current.from && here.to === caret.current.to)) return;
      caret.current = here;
      steps.current.stroke = undefined;
    };
    current.addEventListener("beforeinput", before);
    document.addEventListener("selectionchange", moved);
    return () => {
      current.removeEventListener("beforeinput", before);
      document.removeEventListener("selectionchange", moved);
    };
  }, []);

  const [place, setPlace] = useState<{ left: number; top: number }>();
  const put = (): void => {
    const [words, menu, around] = [field.current, bar.current, area.current];
    if (!words || !menu || !around) return;
    const box = around.getBoundingClientRect();
    const last = [...words.getClientRects()].at(-1) ?? words.getBoundingClientRect();
    const paragraph = words.closest("li, p, td, th, pre, .markdown-heading") ?? around;
    const right = Math.min(paragraph.getBoundingClientRect().right, box.right) - box.left + PAST;
    const next = { left: Math.max(0, right - menu.offsetWidth), top: last.bottom - box.top + UNDER };
    setPlace((known) => (known?.left === next.left && known.top === next.top ? known : next));
  };
  useLayoutEffect(put);
  // In sight as she begins, and while she types over more lines; only once it stands in its place.
  const isPlaced = place !== undefined;
  useLayoutEffect(() => {
    if (isPlaced && document.activeElement === field.current) bar.current?.scrollIntoView?.({ block: "nearest" });
  }, [isPlaced, called, runs]);
  const putAgain = useRef(put);
  putAgain.current = put;
  useEffect(() => {
    if (!area.current || typeof ResizeObserver === "undefined") return undefined;
    const sized = new ResizeObserver(() => putAgain.current());
    sized.observe(area.current);
    return () => sized.disconnect();
  }, [area]);

  const onKeyDown = (event: KeyboardEvent): void => {
    // An input method's own Enter and Escape: 229 is its first key, before it says so.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const isUndo = (event.metaKey || event.ctrlKey) && !event.altKey && pressesLetter(event, "z");
    if (event.key === "Enter") onSave();
    else if (event.key === "Escape") onCancel();
    else if (isUndo && event.shiftKey) stepTo(steps.current.next, steps.current.past);
    else if (isUndo) stepTo(steps.current.past, steps.current.next);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      {createPortal(
        <span
          ref={field}
          className="edited-words"
          role="textbox"
          aria-label={t("Words being edited")}
          contentEditable={isSaving ? "false" : "plaintext-only"}
          suppressContentEditableWarning
          spellCheck={false}
          onInput={(event) => read(strokeOf((event.nativeEvent as InputEvent).inputType))}
          onCompositionStart={() => { isComposing.current = true; }}
          onCompositionEnd={() => { isComposing.current = false; read(""); }}
          onPaste={(event) => {
            event.preventDefault();
            const words = oneLine(event.clipboardData.getData("text/plain"));
            if (words) typeText(words);
          }}
          onDrop={(event) => event.preventDefault()}
          onKeyDown={onKeyDown}
        />, host)}
      <div
        ref={bar}
        className="text-selection-menu words-actions"
        data-text-menu=""
        style={place ?? { visibility: "hidden" }}
        // The words keep the caret while a button is pressed.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        <Button type="button" variant="ghost" size="sm" disabled={isSaving} onClick={onCancel}>{t("Cancel")}</Button>
        <Button type="button" size="sm" disabled={!isChanged || isSaving} onClick={onSave}>{t("Save")}</Button>
      </div>
    </>
  );
};

/** Letters typed or taken out one after another are one stroke; anything else is one by itself. */
const strokeOf = (inputType = ""): string => (/^(insertText|deleteContent(?:Backward|Forward))$/.exec(inputType)?.[0] ?? "");

/** What she wrote, when the words it was for are not there any more. */
export const LostWords = ({ edit: { runs, called }, onClose }: { edit: WordsEdit; onClose: () => void }): JSX.Element => {
  useLocale();
  const box = useRef<HTMLElement>(null);
  const words = wordsOfRuns(runs);
  useEffect(() => { if (called > 0) box.current?.scrollIntoView?.({ block: "nearest" }); }, [called]);
  return (
    <section ref={box} className="comment-box" role="status">
      <small className="text-ui-12 text-ui-text-2">{t("This text has changed in the paper since. What you wrote is kept.")}</small>
      {words && <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{words}</p>}
      <div className="comment-box-actions">
        {words && <CopyButton text={words} label={t("Copy")} size="sm" />}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t("Discard")}</Button>
      </div>
    </section>
  );
};
