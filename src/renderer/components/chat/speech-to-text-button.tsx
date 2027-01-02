import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { MicrophoneIcon, SquareIcon } from "@phosphor-icons/react";

import { IconButton } from "@/renderer/components/primitives";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { formatSpeechElapsed, insertDictatedText } from "../../../shared/speechToText";
import { useSpeechToTextState } from "../../app/use-speech-to-text";
import { isEditable } from "./dictation-target";
import {
  useDictation,
  type DictationNotice,
  type DictationPhase,
  type DictationStopResult
} from "./use-dictation";

export type ResolveDictationForSendResult =
  | { proceed: true; draft: string }
  | { proceed: false };

export interface UseComposerDictationOptions {
  /** Another chat or thread: a recording in progress is dropped. */
  session?: string;
  /** The message field. Looked up when the text arrives. */
  getTextarea: () => HTMLTextAreaElement | null;
  draft: string;
  onDraftChange: (value: string) => void;
  /** Takes words recognized once the field is gone: `add` puts them after the text it is kept with. Without it they are dropped with the field. */
  onLate?: (add: (text: string) => string) => void;
}

export interface ComposerDictation {
  phase: DictationPhase;
  seconds: number;
  notice?: DictationNotice;
  hasPendingSpeech: boolean;
  sending: boolean;
  dismissNotice: () => void;
  start: () => Promise<void>;
  stop: () => Promise<DictationStopResult>;
  cancel: () => void;
  focusField: () => void;
  resolveForSend: () => Promise<ResolveDictationForSendResult>;
}

function mergeDictatedText(
  textarea: HTMLTextAreaElement | null,
  fallbackDraft: string,
  text: string
): { value: string; caret: number } {
  // The field as it is now: she may have typed while it was recognized.
  // A field keeps its caret while the microphone or Send has focus.
  const liveDraft = textarea?.value ?? fallbackDraft;
  return insertDictatedText(
    liveDraft,
    textarea?.selectionStart ?? liveDraft.length,
    textarea?.selectionEnd ?? liveDraft.length,
    text
  );
}

/**
 * Dictation state owned by a composer: supports both standalone mic stop
 * (inserts text at the caret without sending) and send-while-dictating
 * (stops recording, awaits transcription, merges into the live draft, and
 * returns whether the send should proceed).
 */
export function useComposerDictation(options: UseComposerDictationOptions): ComposerDictation {
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const sessionRef = useRef(options.session);
  sessionRef.current = options.session;
  const getTextareaRef = useRef(options.getTextarea);
  getTextareaRef.current = options.getTextarea;
  const latestDraftRef = useRef(options.draft);
  latestDraftRef.current = options.draft;
  const onDraftChangeRef = useRef(options.onDraftChange);
  onDraftChangeRef.current = options.onDraftChange;
  const onLateRef = useRef(options.onLate);
  onLateRef.current = options.onLate;

  const insertAndFocus = useCallback((text: string): { value: string; caret: number } => {
    const next = mergeDictatedText(getTextareaRef.current(), latestDraftRef.current, text);
    onDraftChangeRef.current(next.value);
    window.requestAnimationFrame?.(() => {
      const field = getTextareaRef.current();
      // She may be typing in another one by now.
      if (!field || (document.activeElement !== field && isEditable(document.activeElement))) return;
      field.focus({ preventScroll: true });
      const caret = Math.min(next.caret, field.value.length);
      field.setSelectionRange(caret, caret);
    });
    return next;
  }, []);

  const dictation = useDictation({
    session: options.session,
    outlives: options.onLate !== undefined,
    onText: (text) => {
      if (onLateRef.current && !getTextareaRef.current()) onLateRef.current((kept) => mergeDictatedText(null, kept, text).value);
      else insertAndFocus(text);
    }
  });

  const focusField = useCallback(() => {
    const field = getTextareaRef.current();
    if (field && document.activeElement !== field) {
      field.focus({ preventScroll: true });
    }
  }, []);

  const resolveForSend = useCallback(async (): Promise<ResolveDictationForSendResult> => {
    if (sendingRef.current) return { proceed: false };
    const sessionAtStart = sessionRef.current;
    sendingRef.current = true;
    setSending(true);
    try {
      const result = await dictation.stop({ suppressOnText: true });
      if (result.cancelled || sessionRef.current !== sessionAtStart) {
        return { proceed: false };
      }
      if (result.failed) {
        if (result.text) insertAndFocus(result.text);
        return { proceed: false };
      }
      if (!result.text) {
        return { proceed: true, draft: getTextareaRef.current()?.value ?? latestDraftRef.current };
      }
      const next = mergeDictatedText(getTextareaRef.current(), latestDraftRef.current, result.text);
      onDraftChangeRef.current(next.value);
      return { proceed: true, draft: next.value };
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [dictation.stop, insertAndFocus]);

  const stop = useCallback(() => dictation.stop(), [dictation.stop]);
  const hasPendingSpeech = dictation.phase === "recording" || dictation.phase === "recognizing";

  return {
    phase: dictation.phase,
    seconds: dictation.seconds,
    notice: dictation.notice,
    hasPendingSpeech,
    sending,
    dismissNotice: dictation.dismissNotice,
    start: dictation.start,
    stop,
    cancel: dictation.cancel,
    focusField,
    resolveForSend
  };
}

/** Whether a field has its microphone: speech to text is on and its model is ready. */
export function useHasMicrophone({ phase }: Pick<ComposerDictation, "phase">): boolean {
  return useSpeechToTextState()?.status === "ready" || phase !== "idle";
}

/** Why a dictation gave no text, or a hint; a press takes it off. */
export function DictationNoticeText({ dictation: { notice, dismissNotice }, className }: { dictation: Pick<ComposerDictation, "notice" | "dismissNotice">; className?: string }): JSX.Element | null {
  useLocale();
  if (!notice) return null;
  return (
    <button
      type="button"
      className={cn("composer-dictation-notice", notice.kind === "error" && "is-error", className)}
      role="status"
      title={t("Dismiss")}
      data-testid="composer-dictation-notice"
      onClick={dismissNotice}
    >
      {tMessage(notice.text)}
    </button>
  );
}

interface DictationButtonProps {
  dictation: ComposerDictation;
  disabled?: boolean;
}

/** The microphone of a composer, its notices beside it. */
export const SpeechToTextButton = (props: DictationButtonProps): JSX.Element | null => (
  useHasMicrophone(props.dictation) ? <><DictationNoticeText dictation={props.dictation} /><DictationButton {...props} /></> : null
);

/**
 * The microphone in a text field, shown once speech to text is on and its
 * model is ready. Press to record, press again to put the recognized text
 * where the caret is; nothing is sent.
 */
export function DictationButton(props: DictationButtonProps): JSX.Element | null {
  useLocale();
  const { dictation } = props;
  const isShown = useHasMicrophone(dictation);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const keepFocusRef = useRef(false);
  const prevPhaseRef = useRef(dictation.phase);

  // The microphone and the stop button take turns in one place: keyboard
  // focus follows from one to the other only when activated by keyboard and
  // focus has not moved elsewhere (such as into the message field).
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = dictation.phase;
    if (!keepFocusRef.current) return;
    if (dictation.phase === "recording" || prev === "recording") {
      if (!document.activeElement || document.activeElement === document.body) {
        buttonRef.current?.focus();
      }
    }
    if (dictation.phase === "idle") {
      keepFocusRef.current = false;
    }
  }, [dictation.phase]);

  if (!isShown) return null;
  const rememberKeyboardFocus = (event: MouseEvent<HTMLButtonElement>): void => {
    keepFocusRef.current = event.detail === 0 && document.activeElement === buttonRef.current;
  };
  if (dictation.phase === "recording") {
    const stopDictationLabel = t("Stop dictation and insert text");
    return (
      <button
        ref={buttonRef}
        type="button"
        className="composer-dictation-recording"
        aria-label={stopDictationLabel}
        title={stopDictationLabel}
        data-testid="composer-dictation-stop"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          rememberKeyboardFocus(event);
          void dictation.stop();
        }}
      >
        <span className="composer-dictation-dot" aria-hidden />
        <span className="composer-dictation-time">{formatSpeechElapsed(dictation.seconds)}</span>
        <SquareIcon size={11} aria-hidden />
      </button>
    );
  }
  const busy = dictation.phase === "starting" || dictation.phase === "recognizing" || dictation.sending;
  return (
    <IconButton
      ref={buttonRef}
      label={t(dictation.phase === "recognizing" || dictation.sending ? "Recognizing speech…" : "Dictate")}
      icon={busy ? Spinner : MicrophoneIcon}
      disabled={props.disabled && !busy}
      aria-disabled={busy || undefined}
      data-testid="composer-dictation-start"
      data-busy={busy || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (busy) return;
        rememberKeyboardFocus(event);
        // Mouse clicks keep or move focus into the textarea so Enter can send
        // right after speaking; keyboard activation keeps focus on the toggle.
        if (event.detail > 0) dictation.focusField();
        void dictation.start();
      }}
    />
  );
}
