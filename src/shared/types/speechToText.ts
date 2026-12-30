import type { SpeechHoldKey, SpeechModelId } from "../speechToText";

/**
 * Speech to text on this computer.
 * - unavailable: this build or this computer cannot run it.
 * - off: the User has not turned it on (the model may still be on disk).
 * - downloading / verifying: the model is being fetched or checked.
 * - interrupted: turned on, but the model is incomplete and nothing is
 *   downloading (a failed download, or the app quit during one).
 * - ready: the microphone can be used.
 */
export type SpeechToTextStatus = "unavailable" | "off" | "downloading" | "verifying" | "interrupted" | "ready";

/** One of the models she can choose, whether or not it is the chosen one. */
export interface SpeechModelState {
  /** The size of its whole download. */
  downloadBytes: number;
  /** The space it takes on this disk now; 0 until it is downloaded. */
  diskBytes: number;
  /** Every file of it is on this disk. */
  installed: boolean;
  /** Names of the only languages it recognizes ("English"); any when absent. */
  languages?: readonly string[];
  /** Why it cannot be chosen on this computer. */
  unavailable?: string;
}

/** What is downloaded while the chosen model keeps working: another model to
 *  change to, or (its own name here) what the chosen one lacks for a language
 *  added to this Mac. `declined`: she stopped that second kind. */
export interface SpeechModelSwitch {
  model: SpeechModelId;
  status: "downloading" | "verifying" | "interrupted" | "declined";
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
}

/** The status, sizes and error are about the chosen model. */
export interface SpeechToTextState {
  status: SpeechToTextStatus;
  /** Her on/off choice, whatever the status says. */
  enabled: boolean;
  model: SpeechModelId;
  models: Record<SpeechModelId, SpeechModelState>;
  switching?: SpeechModelSwitch;
  /** The model is fully downloaded and checked, whether or not it is on. */
  modelInstalled: boolean;
  downloadedBytes: number;
  totalBytes: number;
  /** What went wrong, in a sentence for the User. */
  error?: string;
  /** The key held to dictate while the app is in front. */
  holdKey: SpeechHoldKey;
}

export interface DisableSpeechToTextRequest {
  /** Removes every downloaded speech model from this disk. */
  deleteModel: boolean;
}

export interface SetSpeechModelRequest {
  model: SpeechModelId;
  /** Removes the model used until now once the new one is ready. */
  deletePrevious: boolean;
}

export interface TranscribeSpeechRequest {
  /** A 16 kHz mono 16-bit PCM WAV file. */
  audio: Uint8Array;
  /** The end of the text recognized before this piece of a long recording. */
  prompt?: string;
  /** The language found in the recording's first piece, kept for the rest. */
  language?: string;
}

export interface TranscribeSpeechResult {
  text: string;
  /** The language heard, in its model's naming: "whisper:russian",
   *  "tinyasr:ru". Given back with the recording's next pieces. */
  language?: string;
}
