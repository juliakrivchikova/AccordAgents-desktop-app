import { spawn } from "node:child_process";

/** What the loader says: one line each, read by whoever runs it (the hosted
 *  setup puts them on the machine's console). */
export const say = (line: string): void => { process.stdout.write(`accordagents: ${line}\n`); };

/** Refused for good: running the loader again would not help. */
export class Refused extends Error {}

/** A command that ended with an exit code other than 0. */
export class CommandFailed extends Error {
  constructor(message: string, readonly code: number | null) { super(message); }
}

export async function run(command: string, args: string[], options: { user?: string; cwd?: string; input?: string; lines?: (line: string) => void; output?: (text: string) => void } = {}): Promise<void> {
  const [file, argv] = options.user ? ["runuser", ["-u", options.user, "--", command, ...args]] : [command, args];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, argv, { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let tail = "";
    const read = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      tail = `${tail}${text}`.slice(-2_000);
      if (options.lines) for (const line of text.split("\n")) if (line.trim()) options.lines(line.trim());
    };
    child.stdout.on("data", (chunk: Buffer) => {
      if (options.output) options.output(chunk.toString("utf8"));
      else read(chunk);
    });
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new CommandFailed(`${command} ${args[0] ?? ""} failed (${code}): ${tail.trim().slice(-600)}`, code)));
    writeAll(child.stdin, options.input ?? "");
  });
}

/** A command's whole standard output (kept out of every log). */
export async function output(command: string, args: string[], options: { user?: string; input?: string } = {}): Promise<string> {
  let text = "";
  await run(command, args, { ...options, output: (chunk) => { text += chunk; } });
  return text;
}

/** Gives a child its input. A child that exits without reading all of it
 *  closes the pipe (EPIPE), which says nothing more than its exit code does;
 *  unheard, that error ended the whole loader at random (AWS QA 2026-12-18). */
export function writeAll(stdin: NodeJS.WritableStream, input: string | Buffer): void {
  stdin.on("error", () => undefined);
  stdin.end(input);
}

/** Unpacks a .tar.gz, from a file or from bytes, owned by whoever unpacks it. */
export async function untar(archive: string | Buffer, dir: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const piped = typeof archive !== "string";
    const child = spawn("tar", ["-xzf", piped ? "-" : archive, "-C", dir, "--no-same-owner"], { stdio: [piped ? "pipe" : "ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => { errors += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`The machine program could not be unpacked: ${errors.trim().slice(-400)}`)));
    if (piped && child.stdin) writeAll(child.stdin, archive);
  });
}
