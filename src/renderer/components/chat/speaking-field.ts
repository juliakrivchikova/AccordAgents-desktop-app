import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { t } from "../../lib/i18n";
import { spokenInto, tellSpeaking } from "./microphone-lock";
import { useComposerDictation, type ComposerDictation, type UseComposerDictationOptions } from "./speech-to-text-button";
import { ANOTHER_DICTATION, NOT_RECOGNIZED, PARTLY_RECOGNIZED } from "./use-dictation";

/** The field of this window the User dictates into with its microphone. */
interface SpeakingField {
  /** What it belongs to: its comment, its card, its paper. */
  names: readonly string[];
  end: () => Promise<boolean>;
  drop: () => void;
  /** A press on a button that sends waits for its words. */
  isAwaited?: boolean;
}

let speaking: SpeakingField | undefined;
const listeners = new Set<() => void>();

function setSpeaking(next: SpeakingField | undefined): void {
  speaking = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const isSpeakingInto = (name: string): boolean => speaking?.names.includes(name) ?? false;

/** The same, for what is drawn. */
export const useIsSpeakingInto = (name: string): boolean => useSyncExternalStore(subscribe, () => isSpeakingInto(name));

const SILENT: readonly string[] = [];
/** What the field she dictates into in this window belongs to; nothing while she does not. */
export const useSpokenNames = (): readonly string[] => useSyncExternalStore(subscribe, () => speaking?.names ?? SILENT);

/** Ends a dictation into a field of this name (none, into any of this window) and puts its words there. False when some
 *  could not be made out: the field says so, and nothing is sent without them. Throws while another window dictates into it. */
export async function endSpeaking(name?: string): Promise<boolean> {
  if (speaking && (name === undefined || isSpeakingInto(name))) return speaking.end();
  if (name !== undefined && (await spokenInto())(name)) throw new Error(ANOTHER_DICTATION);
  return true;
}

/** Drops what she is saying into a field of this name: she chose something else. */
export const dropSpeaking = (name: string): void => { if (isSpeakingInto(name)) speaking?.drop(); };

interface FieldDictationProps extends Pick<UseComposerDictationOptions, "onLate"> {
  names: readonly string[];
  field: RefObject<HTMLTextAreaElement>;
  value: string;
  onChange: (value: string) => void;
  /** Its words are in the field. */
  onSpoken?: () => void;
}

/** Dictation into a field that what it stands in sends: a comment, an answer on a card. */
export function useFieldDictation({ names, field, value, onChange, onSpoken, onLate }: FieldDictationProps): ComposerDictation {
  const spoken = useRef(onSpoken);
  spoken.current = onSpoken;
  const dictation = useComposerDictation({
    session: names[0],
    getTextarea: () => field.current,
    draft: value,
    onDraftChange: (text) => {
      // Who waits for these words sends what is on screen.
      flushSync(() => onChange(text));
      // As typed: what guards text that is kept nowhere else hears it (unsaved-text.ts).
      field.current?.dispatchEvent(new Event("input", { bubbles: true }));
      spoken.current?.();
    },
    onLate
  });
  const now = useRef(dictation);
  now.current = dictation;
  const isSpeaking = dictation.phase !== "idle";
  const key = names.join("\n");
  const outlives = onLate !== undefined;
  useEffect(() => {
    if (!isSpeaking) return undefined;
    const own: SpeakingField = {
      names: key.split("\n"),
      end: async () => {
        const { phase, cancel, stop } = now.current;
        if (phase === "starting") cancel();
        if (phase === "starting" || phase === "idle") return true;
        const { failed, cancelled, text } = await stop();
        // Nothing was heard, and there is nothing else: not what she means to send.
        return !failed && !cancelled && Boolean(text || field.current?.value.trim());
      },
      drop: () => now.current.cancel()
    };
    setSpeaking(own);
    const untell = tellSpeaking(own.names);
    const end = (): void => {
      untell();
      if (speaking === own) setSpeaking(undefined);
    };
    if (!outlives) return end;
    // Its words may still be on their way when the field is gone: nothing else says then that they could not be made out.
    return () => void now.current.stop().then(({ failed, text }) => {
      end();
      if (failed) toast.error(t(text ? PARTLY_RECOGNIZED : NOT_RECOGNIZED));
    });
  }, [isSpeaking, key, outlives, field]);
  return dictation;
}

interface SendSpokenOptions {
  /** A press that sends nothing counts also when nothing could be made out. */
  isAnyway?: boolean;
  /** It sends though it is gone by then: the words are with its field's onLate. */
  outlives?: boolean;
}

/** A button that sends what stands in a field of this name: with what she is saying into it, once that is there. `send`: as it is drawn then;
 *  one that is gone by then sends nothing. */
export function useSendSpoken(name: string, send: () => void, { isAnyway = false, outlives = false }: SendSpokenOptions = {}): { isSpeaking: boolean; send: () => void } {
  const latest = useRef(send);
  latest.current = send;
  const isSpeaking = useIsSpeakingInto(name);
  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => { isHere.current = false; };
  }, []);
  const press = useCallback(() => {
    const into = isSpeakingInto(name) ? speaking : undefined;
    if (!into) return latest.current();
    if (into.isAwaited) return;
    into.isAwaited = true;
    void into.end().then((isWhole) => {
      into.isAwaited = false;
      if ((isWhole || isAnyway) && (isHere.current || outlives)) latest.current();
    });
  }, [name, isAnyway, outlives]);
  return { isSpeaking, send: press };
}
