import { useCallback, useEffect, useRef, useState } from "react";

import {
  SPEECH_MAX_SECONDS,
  SpeechPieces,
  encodeWavPcm16,
  joinTranscripts,
  speechHasVoice,
  speechPromptFrom
} from "../../../shared/speechToText";
import { cleanIpcError } from "../../lib/ipc-error";
import { takeMicrophone } from "./microphone-lock";
import { startSpeechRecorder, type SpeechRecorder } from "./speech-recorder";

export type DictationPhase = "idle" | "starting" | "recording" | "recognizing";

export interface DictationStopResult {
  text: string;
  failed: boolean;
  cancelled: boolean;
}

/** An error stays until she dismisses it or dictates again; a hint fades. */
export interface DictationNotice {
  text: string;
  kind: "error" | "hint";
}

const MICROPHONE_OFF =
  "Microphone access is off for AccordAgents. Turn it on in System Settings › Privacy & Security › Microphone.";
export const ANOTHER_DICTATION = "Another dictation is in progress.";
export const PARTLY_RECOGNIZED = "Part of the recording could not be recognized.";
const NOTHING_HEARD = "No speech was recognized.";
export const NOT_RECOGNIZED = "Speech could not be recognized.";
/** After this many failed pieces in a row the engine is not waited on for
 *  the rest: each failure restarts it, and each wait can take minutes. */
const FAILURES_IN_A_ROW_LIMIT = 2;
/** A piece's language is kept for the rest only when it had this much text:
 *  a cough or "hmm" says little about the language she speaks. */
const LANGUAGE_MIN_LETTERS = 12;
const HINT_MS = 6_000;

interface Recording {
  stream: MediaStream;
  recorder?: SpeechRecorder;
  pieces: SpeechPieces;
  /** Recognized pieces, in order. */
  texts: string[];
  /** Pieces are recognized one after another, while she still speaks. */
  queue: Promise<void>;
  failure?: string;
  failuresInARow: number;
  /** Found in the first piece; the rest are recognized in the same language. */
  language?: string;
  /** Dropped (another chat, or the key turned out to be a shortcut): nothing
   *  more of it is sent to be recognized. */
  cancelled?: boolean;
}

/** One microphone, one dictation: two fields of a window never record the
 *  same speech twice, nor do two windows (microphone-lock.ts). */
let dictationOwner: symbol | undefined;

/**
 * One dictation at a time in one message field: start records from the
 * microphone, stop recognizes what was said and hands the text over. A new
 * session (another chat or thread, the field going away) drops what is in
 * flight, so text never lands in a message it was not spoken for; one that
 * `outlives` its field (its text is kept apart from it) is recognized then.
 */
export function useDictation(options: { session?: string; outlives?: boolean; onText: (text: string) => void }): {
  phase: DictationPhase;
  seconds: number;
  notice?: DictationNotice;
  dismissNotice: () => void;
  start: () => Promise<void>;
  stop: (options?: { suppressOnText?: boolean }) => Promise<DictationStopResult>;
  /** Drops the recording without recognizing it, and stops recognizing one
   *  that has stopped. */
  cancel: () => void;
  /** Shows a passing note under the field. */
  hint: (text: string) => void;
} {
  const [phase, setPhase] = useState<DictationPhase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [notice, setNotice] = useState<DictationNotice>();
  const recordingRef = useRef<Recording>();
  /** The recording being recognized after it stopped. */
  const stoppingRef = useRef<Recording>();
  const stopPromiseRef = useRef<Promise<DictationStopResult>>();
  const cancelStopRef = useRef<() => void>();
  const suppressOnTextRef = useRef(false);
  const generationRef = useRef(0);
  const ownerRef = useRef(Symbol("dictation"));
  /** Lets another window of the app dictate. */
  const giveBackRef = useRef<() => void>();
  const onTextRef = useRef(options.onText);
  onTextRef.current = options.onText;

  const release = useCallback(() => {
    if (dictationOwner === ownerRef.current) dictationOwner = undefined;
    giveBackRef.current?.();
    giveBackRef.current = undefined;
  }, []);

  const discard = useCallback(() => {
    generationRef.current += 1;
    const recording = recordingRef.current;
    recordingRef.current = undefined;
    if (recording) {
      recording.cancelled = true;
      void recording.recorder?.stop();
      stopTracks(recording.stream);
    }
    // What is still waiting to be recognized is not sent.
    if (stoppingRef.current) stoppingRef.current.cancelled = true;
    stoppingRef.current = undefined;
    cancelStopRef.current?.();
    release();
    setPhase("idle");
    setSeconds(0);
  }, [release]);

  useEffect(() => {
    if (notice?.kind !== "hint") return undefined;
    const timer = window.setTimeout(() => setNotice(undefined), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const stop = useCallback((stopOptions?: { suppressOnText?: boolean }): Promise<DictationStopResult> => {
    if (stopPromiseRef.current) {
      if (stopOptions?.suppressOnText) suppressOnTextRef.current = true;
      return stopPromiseRef.current;
    }
    const recording = recordingRef.current;
    if (!recording) return Promise.resolve({ text: "", failed: false, cancelled: true });
    const generation = generationRef.current;
    recordingRef.current = undefined;
    stoppingRef.current = recording;
    suppressOnTextRef.current = Boolean(stopOptions?.suppressOnText);
    setPhase("recognizing");

    let finish!: (result: DictationStopResult) => void;
    let settled = false;
    const settle = (result: DictationStopResult): void => {
      if (settled) return;
      settled = true;
      finish(result);
    };
    const promise = new Promise<DictationStopResult>((resolve) => {
      finish = resolve;
    });
    stopPromiseRef.current = promise;
    cancelStopRef.current = () => {
      if (stopPromiseRef.current === promise) stopPromiseRef.current = undefined;
      cancelStopRef.current = undefined;
      suppressOnTextRef.current = false;
      settle({ text: "", failed: false, cancelled: true });
    };

    void (async () => {
      let result: DictationStopResult = { text: "", failed: false, cancelled: false };
      try {
        try {
          await recording.recorder?.stop();
        } finally {
          stopTracks(recording.stream);
        }
        if (generation !== generationRef.current) {
          result = { text: "", failed: false, cancelled: true };
          return;
        }
        // Only what was said since the last piece is still to recognize.
        const rest = recording.pieces.finish();
        if (rest.length) recognizePiece(recording, rest);
        await recording.queue;
        if (generation !== generationRef.current) {
          result = { text: "", failed: false, cancelled: true };
          return;
        }
        const text = joinTranscripts(recording.texts);
        const failed = Boolean(recording.failure);
        if (text && !suppressOnTextRef.current) onTextRef.current(text);
        if (recording.failure) {
          setNotice({ text: text ? PARTLY_RECOGNIZED : recording.failure, kind: "error" });
        } else if (!text) {
          setNotice({ text: NOTHING_HEARD, kind: "hint" });
        }
        result = { text, failed, cancelled: false };
      } catch (error) {
        if (generation !== generationRef.current) {
          result = { text: "", failed: false, cancelled: true };
          return;
        }
        setNotice({ text: cleanIpcError(error) || NOT_RECOGNIZED, kind: "error" });
        result = { text: "", failed: true, cancelled: false };
      } finally {
        if (stoppingRef.current === recording) stoppingRef.current = undefined;
        if (stopPromiseRef.current === promise) {
          stopPromiseRef.current = undefined;
          cancelStopRef.current = undefined;
          suppressOnTextRef.current = false;
        }
        if (generation === generationRef.current) {
          release();
          setPhase("idle");
          setSeconds(0);
        }
        settle(result);
      }
    })();

    return promise;
  }, [release]);

  const { outlives = false } = options;
  useEffect(() => () => {
    if (outlives && (recordingRef.current || stoppingRef.current)) void stop();
    else discard();
  }, [discard, stop, outlives, options.session]);

  // The time shown while recording; at the limit the recording stops and is
  // recognized, so nothing past it is lost.
  useEffect(() => {
    if (phase !== "recording") return undefined;
    const startedAt = Date.now();
    let lastPrepare = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(elapsed);
      if (elapsed >= SPEECH_MAX_SECONDS) void stop();
      // A long recording keeps the model loaded: it leaves memory only
      // ten minutes after the last dictation, not during one.
      if (Date.now() - lastPrepare >= 60_000) {
        lastPrepare = Date.now();
        void window.consensus.prepareSpeechToText?.().catch(() => undefined);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase, stop]);

  const start = useCallback(async () => {
    if (recordingRef.current) return;
    if (phase !== "idle") {
      if (phase === "recognizing") setNotice({ text: "Still recognizing the last dictation.", kind: "hint" });
      return;
    }
    if (dictationOwner && dictationOwner !== ownerRef.current) {
      setNotice({ text: ANOTHER_DICTATION, kind: "hint" });
      return;
    }
    dictationOwner = ownerRef.current;
    const generation = ++generationRef.current;
    setNotice(undefined);
    setSeconds(0);
    setPhase("starting");
    let stream: MediaStream | undefined;
    try {
      const giveBack = await takeMicrophone();
      if (generation !== generationRef.current) return giveBack?.();
      if (!giveBack) {
        setNotice({ text: ANOTHER_DICTATION, kind: "hint" });
        release();
        setPhase("idle");
        return;
      }
      giveBackRef.current = giveBack;
      const allowed = await window.consensus.requestMicrophoneAccess();
      if (generation !== generationRef.current) return;
      if (!allowed) {
        setNotice({ text: MICROPHONE_OFF, kind: "error" });
        release();
        setPhase("idle");
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      if (generation !== generationRef.current) {
        stopTracks(stream);
        return;
      }
      const recording: Recording = { stream, pieces: new SpeechPieces(), texts: [], queue: Promise.resolve(), failuresInARow: 0 };
      recording.recorder = await startSpeechRecorder({
        stream,
        onSamples: (samples) => {
          // A long recording is recognized piece by piece as she speaks.
          const piece = recording.pieces.push(samples);
          if (piece) recognizePiece(recording, piece);
        }
      });
      if (generation !== generationRef.current) {
        void recording.recorder.stop();
        stopTracks(stream);
        return;
      }
      // A microphone that goes away (unplugged, headset off) ends the
      // recording with what was said so far.
      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (recordingRef.current === recording) void stop();
        };
      }
      recordingRef.current = recording;
      setPhase("recording");
      // The model loads while she speaks, instead of after she stops.
      void window.consensus.prepareSpeechToText?.().catch(() => undefined);
    } catch (error) {
      if (stream) stopTracks(stream);
      if (generation !== generationRef.current) return;
      const name = error instanceof DOMException ? error.name : "";
      setNotice({
        text: name === "NotAllowedError" || name === "SecurityError"
          ? MICROPHONE_OFF
          : name === "NotFoundError"
            ? "No microphone was found."
            : "The microphone could not be started.",
        kind: "error"
      });
      discard();
    }
  }, [discard, phase, release, stop]);

  const hint = useCallback((text: string) => setNotice({ text, kind: "hint" }), []);
  return { phase, seconds, notice, dismissNotice: () => setNotice(undefined), start, stop, cancel: discard, hint };
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

/**
 * Queues one piece; each is given the end of the text before it and the
 * language of the first. A piece with no voice in it (a pause) is skipped,
 * and so is the rest once the engine has failed twice in a row.
 */
function recognizePiece(recording: Recording, samples: Float32Array): void {
  if (recording.cancelled || !speechHasVoice(samples)) return;
  const audio = encodeWavPcm16(samples);
  recording.queue = recording.queue.then(async () => {
    if (recording.cancelled || recording.failuresInARow >= FAILURES_IN_A_ROW_LIMIT) return;
    try {
      const prompt = speechPromptFrom(joinTranscripts(recording.texts));
      const result = await window.consensus.transcribeSpeech({
        audio,
        ...(prompt ? { prompt } : {}),
        ...(recording.language ? { language: recording.language } : {})
      });
      recording.texts.push(result.text);
      recording.failuresInARow = 0;
      if ((result.text.match(/\p{L}/gu)?.length ?? 0) >= LANGUAGE_MIN_LETTERS) recording.language ??= result.language;
    } catch (error) {
      recording.failuresInARow += 1;
      recording.failure ??= cleanIpcError(error) || NOT_RECOGNIZED;
    }
  });
}
