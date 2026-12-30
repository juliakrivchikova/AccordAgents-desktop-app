import { spawn, type ChildProcess } from "node:child_process";

import type { SpeechEngine, SpeechPieceContext } from "../whisperServer";

export interface TinyAsrEngineOptions {
  programPath: string;
  vadPath: string;
  lidPath: string;
  /** The recognizers on this disk, each with the languages wanted from it. */
  packs: () => Array<{ path: string; languages: readonly string[] }>;
}

const STDERR_TAIL_CHARS = 2_000;

/**
 * TinyASR, run once per recording (native/tinyasr-engine): its model loads in
 * a fraction of a second, so nothing is kept in memory between dictations and
 * nothing is left running if the app goes away.
 */
export class TinyAsrEngine implements SpeechEngine {
  private readonly running = new Set<ChildProcess>();

  constructor(private readonly options: TinyAsrEngineOptions) {}

  isWarm(): boolean {
    return false;
  }

  async prepare(): Promise<void> {}

  async stop(): Promise<void> {
    for (const child of this.running) child.kill("SIGKILL");
  }

  /** The text before a piece is not used: this model takes no prompt. */
  transcribe(wav: Uint8Array, timeoutMs: number, context: SpeechPieceContext = {}): Promise<{ text: string; language?: string }> {
    const { programPath, vadPath, lidPath, packs } = this.options;
    const args = [
      "--vad", vadPath,
      "--lid", lidPath,
      ...packs().flatMap((pack) => ["--pack", pack.path, pack.languages.join(",")]),
      ...(context.language ? ["--language", context.language] : [])
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(programPath, args, { stdio: ["pipe", "pipe", "pipe"] });
      this.running.add(child);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);
      const output: Buffer[] = [];
      let errors = "";
      child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => {
        errors = `${errors}${chunk.toString("utf8")}`.slice(-STDERR_TAIL_CHARS);
      });
      const finish = (): void => {
        clearTimeout(timer);
        this.running.delete(child);
      };
      child.once("error", (error) => {
        finish();
        reject(error);
      });
      child.once("close", (code, signal) => {
        finish();
        if (timedOut) return reject(new Error(`The speech engine did not answer in ${Math.round(timeoutMs / 1000)} s.`));
        if (code !== 0) return reject(new Error(`The speech engine stopped (${code ?? signal}): ${errors.trim()}`));
        try {
          resolve(readAnswer(Buffer.concat(output).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
      // It may stop before reading everything; its exit says why.
      child.stdin.on("error", () => undefined);
      child.stdin.end(wav);
    });
  }
}

function readAnswer(body: string): { text: string; language?: string } {
  const parsed = JSON.parse(body) as { text?: unknown; language?: unknown };
  if (typeof parsed.text !== "string") throw new Error("The speech engine gave no text.");
  return { text: parsed.text, ...(typeof parsed.language === "string" ? { language: parsed.language } : {}) };
}
