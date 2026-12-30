import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_SPEECH_HOLD_KEY,
  DEFAULT_SPEECH_MODEL,
  SPEECH_MAX_SECONDS,
  SPEECH_MIN_SECONDS,
  SPEECH_MODEL_NAMES,
  cleanTranscript,
  isSpeechHoldKey,
  isSpeechModel,
  speechWavIsSilent,
  speechWavSeconds
} from "../../shared/speechToText";
import type { SpeechHoldKey, SpeechModelId } from "../../shared/speechToText";
import type { SetSpeechModelRequest, SpeechModelState, SpeechModelSwitch, SpeechToTextState, TranscribeSpeechResult } from "../../shared/types";
import { SpeechModelStore, type SpeechModelStoreOptions } from "./speechToText/modelStore";
import type { SpeechModelSetup } from "./speechToText/models";
import { ENGINE_DIR_PREFIX, type SpeechEngine, type SpeechPieceContext } from "./whisperServer";

export interface SpeechToTextServiceOptions extends Pick<SpeechModelStoreOptions, "dir" | "fetch" | "freeBytes" | "stallMs" | "progressIntervalMs" | "log"> {
  models: Record<SpeechModelId, SpeechModelSetup>;
}

interface StoredChoice {
  enabled: boolean;
  holdKey: SpeechHoldKey;
  model: SpeechModelId;
  /** The model to change to once it is downloaded. */
  next?: SetSpeechModelRequest;
  /** Files of the chosen model she stopped the download of (for a language
   *  added to this Mac): they are not started again by themselves. */
  declined?: string[];
}

/** Recordings an earlier version left in the temporary folder by a crash. */
const STALE_RECORDING_MS = 60 * 60 * 1000;
const TEMP_PREFIX = "accordagents-speech-";

/**
 * Speech to text on this computer: the User's on/off choice and speech model,
 * and recognition of one recording at a time by the model's program, which
 * the app ships. While another model is being downloaded, the chosen one
 * keeps working; the change happens once the new one is ready.
 */
export class SpeechToTextService {
  private readonly choicePath: string;
  private readonly stores: Record<SpeechModelId, SpeechModelStore>;
  /** One engine per model for the app's life (programs do not move). */
  private readonly engines = new Map<SpeechModelId, SpeechEngine>();
  private readonly listeners = new Set<(state: SpeechToTextState) => void>();
  private loaded?: Promise<void>;
  private choice: StoredChoice = { enabled: false, holdKey: DEFAULT_SPEECH_HOLD_KEY, model: DEFAULT_SPEECH_MODEL };
  private transcriptions: Promise<unknown> = Promise.resolve();
  /** Why the change to a downloaded model did not go through. */
  private changeError?: string;
  /** Turning off is under way: nothing may start the engine again. */
  private turningOff = false;
  /** Turning on and off and changing the model run one at a time, so a quick
   *  on-off-on never removes a download another action has just started. */
  private actions: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: SpeechToTextServiceOptions) {
    this.choicePath = path.join(options.dir, "settings.json");
    this.stores = { whisper: this.createStore("whisper"), tinyasr: this.createStore("tinyasr") };
  }

  onState(listener: (state: SpeechToTextState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async getState(): Promise<SpeechToTextState> {
    await this.load();
    return this.snapshot();
  }

  /** Whether the microphone may be used now. Answers from what is loaded,
   *  for checks that cannot wait. */
  isReadyNow(): boolean {
    return !this.turningOff && this.snapshot().status === "ready";
  }

  /** Turns it on, downloading the model if needed, or resumes a download. */
  enable(): Promise<SpeechToTextState> {
    return this.serialize(async () => {
      const { enabled, model, next } = this.choice;
      if (this.unavailable(model)) return;
      if (!enabled) await this.save({ enabled: true });
      if (next && this.store.usable) {
        this.stores[next.model].start();
        await this.finishChange();
        return;
      }
      // The old model was removed outside the app: nothing to wait with.
      if (next) await this.change(next);
      if (this.choice.declined) await this.save({ declined: undefined });
      this.store.start();
    });
  }

  /**
   * Changes the speech model. When speech to text works now and the other
   * model is not here yet, it is downloaded first and the current one keeps
   * working meanwhile.
   */
  setModel(request: SetSpeechModelRequest): Promise<SpeechToTextState> {
    return this.serialize(async () => {
      const unavailable = this.unavailable(request.model);
      if (unavailable) throw new Error(unavailable);
      // Asked again for the same one, its download goes on from where it is.
      if (this.choice.next?.model !== request.model) await this.dropNext();
      if (request.model === this.choice.model) return;
      const target = this.stores[request.model];
      if (!this.store.complete) await this.store.cancel();
      if (this.snapshot().status === "ready" && !target.complete) {
        await this.save({ next: request });
        target.start();
        return;
      }
      await this.change(request);
      if (this.choice.enabled) target.start();
    });
  }

  /** Stops the download that runs beside the working model (another model,
   *  or a language added to this Mac) and removes what arrived. The working
   *  model stays on, also when the download ended a moment before. */
  cancelDownload(): Promise<SpeechToTextState> {
    return this.serialize(async () => {
      if (this.choice.next) return this.dropNext();
      if (!this.choice.enabled || !this.store.usable || this.store.complete) return;
      await this.store.cancel();
      if (!this.store.complete) await this.save({ declined: this.store.missing });
    });
  }

  /** Turns it off, also in the middle of the first download: what arrived of
   *  it is removed, and a model that is whole is kept unless asked. */
  disable(request: { deleteModel: boolean }): Promise<SpeechToTextState> {
    return this.serialize(() => this.turnOff(request.deleteModel));
  }

  /** The key held to dictate; kept whether speech to text is on or off. */
  setHoldKey(holdKey: unknown): Promise<SpeechToTextState> {
    return this.serialize(async () => {
      if (!isSpeechHoldKey(holdKey)) throw new Error("That key cannot be used to dictate.");
      if (holdKey !== this.choice.holdKey) await this.save({ holdKey });
    });
  }

  /**
   * Starts loading the model when she presses the microphone, so it is
   * ready, or nearly, by the time she stops speaking. Returns at once.
   */
  async prepare(): Promise<void> {
    await this.load();
    if (!this.isReadyNow()) return;
    this.engine().prepare().catch((error: unknown) => {
      this.options.log?.("speech.prepare-failed", { message: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Frees the model's memory now (the app is quitting). */
  shutdown(): Promise<void> {
    return this.stopEngines("app-quit");
  }

  /** Recognizes one recording, or one piece of a long one. Recordings wait
   *  for each other: one engine at a time holds the model in memory. */
  async transcribe(audio: Uint8Array, context: SpeechPieceContext = {}): Promise<TranscribeSpeechResult> {
    await this.load();
    return this.inTurn(() => this.transcribeNow(audio, context));
  }

  private get store(): SpeechModelStore {
    return this.stores[this.choice.model];
  }

  private createStore(model: SpeechModelId): SpeechModelStore {
    const { dir, fetch, freeBytes, stallMs, progressIntervalMs, log, models } = this.options;
    return new SpeechModelStore({
      dir, fetch, freeBytes, stallMs, progressIntervalMs,
      files: models[model].files,
      folder: models[model].folder,
      log: (event, payload) => log?.(event, { model, ...payload }),
      onChange: () => this.emit(),
      onComplete: () => { void this.serialize(() => this.finishChange()); }
    });
  }

  private unavailable(model: SpeechModelId): string | undefined {
    const program = this.options.models[model].program();
    return "unavailable" in program ? program.unavailable : undefined;
  }

  private engine(): SpeechEngine {
    const { model } = this.choice;
    const running = this.engines.get(model);
    if (running) return running;
    const program = this.options.models[model].program();
    if ("unavailable" in program) throw new Error(program.unavailable);
    const engine = this.options.models[model].createEngine(program.path, this.stores[model]);
    this.engines.set(model, engine);
    return engine;
  }

  private async stopEngines(reason: string): Promise<void> {
    await Promise.all([...this.engines.values()].map((engine) => engine.stop(reason)));
  }

  private serialize(action: () => Promise<void>): Promise<SpeechToTextState> {
    const run = this.actions.then(async () => {
      await this.load();
      await action();
      this.emit();
      return this.snapshot();
    });
    this.actions = run.catch(() => undefined);
    return run;
  }

  /** Runs after the recordings already being recognized. */
  private inTurn<T>(action: () => Promise<T>): Promise<T> {
    const run = this.transcriptions.then(action);
    this.transcriptions = run.catch(() => undefined);
    return run;
  }

  /** Changes to the model she asked for once every file of it is here. */
  private async finishChange(): Promise<void> {
    const { next } = this.choice;
    if (!next || !this.stores[next.model].complete) return;
    try {
      await this.change(next);
    } catch (error) {
      this.changeError = `${SPEECH_MODEL_NAMES[next.model]} is downloaded, but the change could not be saved. Check the free disk space and try again.`;
      this.options.log?.("speech.change-failed", { message: error instanceof Error ? error.message : String(error) });
    }
  }

  private async change({ model, deletePrevious }: SetSpeechModelRequest): Promise<void> {
    const previous = this.choice.model;
    // Never in the middle of a recording: it ends with the model it began.
    await this.inTurn(async () => {
      await this.save({ model, next: undefined, declined: undefined });
      await this.engines.get(previous)?.stop("model-changed");
      if (deletePrevious) await this.stores[previous].remove();
      this.options.log?.("speech.model-changed", { model, deletePrevious });
    });
  }

  /** Gives up a change of model that waits for its download. */
  private async dropNext(): Promise<void> {
    const { next } = this.choice;
    if (!next) return;
    await this.save({ next: undefined });
    await this.stores[next.model].cancel();
  }

  private async turnOff(deleteModels: boolean): Promise<void> {
    // Before anything is awaited: a dictation or microphone press arriving
    // meanwhile must not load the model again.
    this.turningOff = true;
    try {
      await this.stopEngines("turned-off");
      for (const store of Object.values(this.stores)) {
        if (deleteModels) await store.remove();
        else await store.cancel();
      }
      await this.save({ enabled: false, next: undefined, declined: undefined });
      this.options.log?.("speech.disabled", { deleteModels });
    } finally {
      this.turningOff = false;
    }
  }

  private async transcribeNow(audio: Uint8Array, context: SpeechPieceContext): Promise<TranscribeSpeechResult> {
    const { model } = this.choice;
    const unavailable = this.unavailable(model);
    if (unavailable) throw new Error(unavailable);
    if (!this.choice.enabled || !this.store.usable || this.turningOff) {
      throw new Error("Speech to text is not ready. Turn it on in Settings › General.");
    }
    const length = speechWavSeconds(audio);
    if ("error" in length) throw new Error(length.error);
    if (length.seconds < SPEECH_MIN_SECONDS || speechWavIsSilent(audio)) return { text: "" };
    if (length.seconds > SPEECH_MAX_SECONDS + 5) {
      throw new Error(`The recording is longer than ${SPEECH_MAX_SECONDS / 60} minutes. Record it in parts.`);
    }
    await this.store.refresh();
    if (!this.store.usable) {
      // Removed outside the app: say so instead of failing every dictation.
      await this.engines.get(model)?.stop("model-missing");
      this.emit();
      throw new Error("The speech model is missing. Turn speech to text off and on in Settings › General to download it again.");
    }
    const startedAt = Date.now();
    const engine = this.engine();
    const warm = engine.isWarm();
    // Each model names languages its own way, so a name goes out marked with
    // its model: a recording that began with the other one has its language
    // found again.
    const mark = `${model}:`;
    const language = context.language?.startsWith(mark) ? context.language.slice(mark.length) : undefined;
    try {
      // For recognition once the model is loaded (loading has its own limit):
      // several times slower than real time is already broken, and a hung
      // engine must not hold every later recording in the queue for long.
      const timeoutMs = 2 * 60 * 1000 + Math.ceil(length.seconds) * 1000;
      const heard = await engine.transcribe(audio, timeoutMs, { ...context, language });
      const text = cleanTranscript(heard.text);
      this.options.log?.("speech.transcribed", {
        model,
        seconds: Math.round(length.seconds * 10) / 10,
        ms: Date.now() - startedAt,
        warm,
        characters: text.length
      });
      return { text, ...(heard.language ? { language: `${mark}${heard.language}` } : {}) };
    } catch (error) {
      this.options.log?.("speech.transcribe-failed", { model, message: error instanceof Error ? error.message : String(error) });
      throw new Error("Speech could not be recognized. Try again.");
    }
  }

  private snapshot(): SpeechToTextState {
    const { store } = this;
    const { enabled, holdKey, model } = this.choice;
    const switching = this.switching();
    const base = {
      enabled,
      holdKey,
      model,
      models: { whisper: this.modelState("whisper"), tinyasr: this.modelState("tinyasr") },
      ...(switching ? { switching } : {}),
      modelInstalled: store.complete,
      downloadedBytes: store.downloadedBytes,
      totalBytes: store.totalBytes
    };
    const unavailable = this.unavailable(model);
    if (unavailable) return { ...base, status: "unavailable", error: unavailable };
    if (!store.usable && store.phase !== "idle") return { ...base, status: store.phase };
    if (!enabled) return { ...base, status: "off" };
    if (store.usable) return { ...base, status: "ready" };
    return { ...base, status: "interrupted", error: store.error ?? "The download was interrupted." };
  }

  private modelState(model: SpeechModelId): SpeechModelState {
    const store = this.stores[model];
    const unavailable = this.unavailable(model);
    return {
      downloadBytes: store.totalBytes,
      diskBytes: store.diskBytes,
      installed: store.complete,
      languages: this.options.models[model].languages,
      ...(unavailable ? { unavailable } : {})
    };
  }

  /** What downloads beside the working model: the one to change to, or what
   *  the working one lacks for a language added to this Mac. */
  private switching(): SpeechModelSwitch | undefined {
    const { enabled, next } = this.choice;
    const model = next?.model ?? this.choice.model;
    const store = this.stores[model];
    if (!next && (!enabled || !store.usable || store.complete)) return undefined;
    const base = { model, downloadedBytes: store.downloadedBytes, totalBytes: store.totalBytes };
    if (store.phase !== "idle") return { ...base, status: store.phase };
    // Whole, and about to be changed to.
    if (store.complete && !this.changeError) return { ...base, status: "verifying" };
    if (!next && !store.error && !this.undeclined) return { ...base, status: "declined" };
    const error = (store.complete ? this.changeError : store.error) ?? `The ${SPEECH_MODEL_NAMES[model]} download was interrupted.`;
    return { ...base, status: "interrupted", error };
  }

  private emit(): void {
    const state = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch {
        // A closed window must not stop the others from hearing.
      }
    }
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      const stored = await readFile(this.choicePath, "utf8").then(readChoice, () => undefined);
      if (stored) this.choice = stored;
      await Promise.all(Object.values(this.stores).map((store) => store.refresh()));
      await removeStaleRecordings();
      const { enabled, model, next } = this.choice;
      // The Mac's languages may have changed to ones it does not know.
      if (next && this.unavailable(next.model)) this.choice.next = undefined;
      // A change whose download had finished. It waits for this load, so it
      // cannot be awaited here.
      else if (next) void this.serialize(() => this.finishChange());
      // What the model lacks for a language added to this Mac since.
      else if (enabled && this.store.usable && !this.unavailable(model) && this.undeclined) this.store.start(this.choice.declined);
    })();
    return this.loaded;
  }

  /** Whether the chosen model lacks a file she did not stop the download of. */
  private get undeclined(): boolean {
    return this.store.missing.some((file) => !this.choice.declined?.includes(file));
  }

  /** Saved first, then applied: a failed save leaves the app as it was. */
  private async save(change: Partial<StoredChoice>): Promise<void> {
    const choice = { ...this.choice, ...change };
    await mkdir(this.options.dir, { recursive: true });
    // Put in place whole: a full disk must not leave an empty file.
    await writeFile(`${this.choicePath}.new`, `${JSON.stringify(choice)}\n`);
    await rename(`${this.choicePath}.new`, this.choicePath);
    this.choice = choice;
    if ("next" in change) this.changeError = undefined;
  }
}

function readChoice(text: string): StoredChoice | undefined {
  try {
    const stored = JSON.parse(text) as Partial<StoredChoice>;
    const model = isSpeechModel(stored.model) ? stored.model : DEFAULT_SPEECH_MODEL;
    const { next } = stored;
    return {
      enabled: stored.enabled === true,
      holdKey: isSpeechHoldKey(stored.holdKey) ? stored.holdKey : DEFAULT_SPEECH_HOLD_KEY,
      model,
      ...(Array.isArray(stored.declined) ? { declined: stored.declined.filter((file) => typeof file === "string") } : {}),
      ...(isSpeechModel(next?.model) && next.model !== model ? { next: { model: next.model, deletePrevious: next.deletePrevious === true } } : {})
    };
  } catch {
    return undefined;
  }
}

/** The programs that run the models, as `folder/name`. */
export const SPEECH_PROGRAMS: Record<SpeechModelId, string> = {
  whisper: path.join("whisper", "whisper-server"),
  tinyasr: path.join("tinyasr", "accordagents-tinyasr")
};

/** Where a model's program is: beside the asar in the app, in dist in a
 *  checkout. Only Apple Silicon Macs have them. */
export function resolveSpeechProgram(input: {
  model: SpeechModelId;
  platform: NodeJS.Platform;
  arch: string;
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  override?: string;
}): { path: string } | { unavailable: string } {
  if (input.platform !== "darwin" || input.arch !== "arm64") {
    return { unavailable: "Speech to text works on Macs with Apple silicon." };
  }
  // A signed app never runs another program picked by its environment.
  const candidate = (input.packaged ? undefined : input.override?.trim())
    || (input.packaged
      ? path.join(input.resourcesPath, SPEECH_PROGRAMS[input.model])
      : path.join(input.appPath, "dist", SPEECH_PROGRAMS[input.model]));
  if (!existsSync(candidate)) {
    return { unavailable: "Speech to text is not included in this build of the app." };
  }
  return { path: candidate };
}

/**
 * Left in the temporary folder by a crash: recordings from versions that ran
 * whisper-cli, and engine socket folders. Removed when the app starts.
 */
async function removeStaleRecordings(): Promise<void> {
  const dir = os.tmpdir();
  const names = await readdir(dir).catch(() => [] as string[]);
  const now = Date.now();
  for (const name of names) {
    if (!name.startsWith(TEMP_PREFIX) && !name.startsWith(ENGINE_DIR_PREFIX)) continue;
    const file = path.join(dir, name);
    const info = await stat(file).catch(() => undefined);
    if (info && now - info.mtimeMs > STALE_RECORDING_MS) await rm(file, { recursive: true, force: true }).catch(() => undefined);
  }
}
