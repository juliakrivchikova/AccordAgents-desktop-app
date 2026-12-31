import {
  SPEECH_MODEL_BYTES,
  SPEECH_MODEL_FILE,
  SPEECH_MODEL_SHA256,
  SPEECH_MODEL_URL
} from "../../../shared/speechToText";
import { WhisperServerEngine, type SpeechEngine } from "../whisperServer";
import type { SpeechModelFile, SpeechModelStore } from "./modelStore";
import { TinyAsrEngine } from "./tinyAsrEngine";
import { TINYASR_LID, TINYASR_PACKS, TINYASR_REVISION, TINYASR_VAD, type TinyAsrDownload, type TinyAsrPack } from "./tinyAsrPacks";

type Log = (event: string, payload: Record<string, unknown>) => void;

/** What the service needs to know about one speech model. */
export interface SpeechModelSetup {
  files: readonly SpeechModelFile[];
  folder?: string;
  /** Names of the only languages it recognizes ("English"); any when absent. */
  languages?: readonly string[];
  /** The program that runs it, or why this computer cannot. */
  program: () => { path: string } | { unavailable: string };
  createEngine: (programPath: string, store: SpeechModelStore) => SpeechEngine;
}

/** She chose: loaded when she presses the microphone, gone 10 minutes after
 *  the last dictation. */
const WHISPER_IDLE_MS = 10 * 60 * 1000;

export function whisperModel(program: SpeechModelSetup["program"], log?: Log): SpeechModelSetup {
  const file: SpeechModelFile = { path: SPEECH_MODEL_FILE, url: SPEECH_MODEL_URL, bytes: SPEECH_MODEL_BYTES, sha256: SPEECH_MODEL_SHA256 };
  return {
    files: [file],
    program,
    createEngine: (serverPath, store) => new WhisperServerEngine({ serverPath, modelPath: store.pathOf(file), idleMs: WHISPER_IDLE_MS, log })
  };
}

/** TinyASR for the languages this Mac is set to (the User, 2026-12-30): only
 *  their recognizers are downloaded, and speech is taken for one of them. */
export function tinyAsrModel(program: SpeechModelSetup["program"], macLanguages: readonly string[]): SpeechModelSetup {
  const folder = "tinyasr";
  const file = (name: string, download: TinyAsrDownload): SpeechModelFile => ({
    path: `${folder}/${TINYASR_REVISION.slice(0, 7)}/${name}`,
    url: `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${TINYASR_REVISION}/models/${name}.gz`,
    bytes: download.bytes,
    sha256: download.sha256,
    gzip: true
  });
  const vad = file("silero_vad.onnx", TINYASR_VAD);
  const lid = file("tinylid.bin", TINYASR_LID);
  const packs = tinyAsrPacksFor(macLanguages).map(({ pack, languages }) => ({
    file: { ...file(`${pack.name}.tzf`, pack), oneOf: true },
    languages
  }));
  return {
    files: packs.length ? [vad, lid, ...packs.map((pack) => pack.file)] : [],
    folder,
    languages: [...new Set(macLanguages.filter((language) => tinyAsrPacksFor([language]).length > 0).map(languageName))],
    program: () => packs.length ? program() : { unavailable: "TinyASR does not know the languages this Mac is set to." },
    createEngine: (programPath, store) => new TinyAsrEngine({
      programPath,
      vadPath: store.pathOf(vad),
      lidPath: store.pathOf(lid),
      packs: () => packs
        .filter((pack) => store.has(pack.file))
        .map((pack) => ({ path: store.pathOf(pack.file), languages: pack.languages }))
    })
  };
}

/** TinyASR's codes where they are not the plain language code. */
const TINYASR_CODES: Record<string, string> = {
  "sr-Latn": "sr_latn",
  "uz-Cyrl": "uz-Cyrl",
  "zh-Hant": "zh-Hant",
  ckb: "ku-Sorani",
  ku: "ku-Kurmanji",
  nb: "no-Bokmål",
  nn: "no-Nynorsk",
  no: "no-Bokmål",
  uz: "uz-Latn",
  zh: "zh-Hans"
};

/**
 * The fewest recognizers that cover the Mac's languages ("en-CY", "ru-CY"),
 * and which of those languages each is for. Languages TinyASR does not know
 * are left out.
 */
export function tinyAsrPacksFor(macLanguages: readonly string[]): Array<{ pack: TinyAsrPack; languages: string[] }> {
  let wanted = [...new Set(macLanguages.map(tinyAsrCode))]
    .filter((code) => TINYASR_PACKS.some((pack) => pack.languages.includes(code)));
  const chosen: Array<{ pack: TinyAsrPack; languages: string[] }> = [];
  while (wanted.length > 0) {
    const covered = (pack: TinyAsrPack): string[] => wanted.filter((code) => pack.languages.includes(code));
    const best = TINYASR_PACKS.reduce((top, pack) => covered(pack).length > covered(top).length ? pack : top);
    chosen.push({ pack: best, languages: covered(best) });
    wanted = wanted.filter((code) => !best.languages.includes(code));
  }
  return chosen;
}

function tinyAsrCode(macLanguage: string): string {
  try {
    const { language, script } = new Intl.Locale(macLanguage).maximize();
    return TINYASR_CODES[`${language}-${script}`] ?? TINYASR_CODES[language] ?? language;
  } catch {
    return macLanguage;
  }
}

function languageName(macLanguage: string): string {
  const { language } = new Intl.Locale(macLanguage);
  return new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? language;
}
