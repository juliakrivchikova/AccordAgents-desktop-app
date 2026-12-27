import { chmod, lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { ScriptFile, ScriptRunRow } from "../../../../shared/scripts";
import { validateScriptFiles, type ScriptHeldMessage, type ScriptRateState, type ScriptRecord, type ScriptRuntimeState } from "../../scriptStore";

/** Raw bytes per part of a moving task: a frame of the machine link is
 *  bounded, and its other traffic must not wait behind one task. */
export const MOVE_PART_BYTES = 1_572_864;
/** What a task keeps for itself (ACCORD_STATE_DIR) moves with it up to this
 *  size; past it the task starts there without it, and the chat says so. */
const STATE_MAX_BYTES = 32 * 1024 * 1024;
const STATE_MAX_FILES = 2_000;
const PACKAGE_MAX_BYTES = 128 * 1024 * 1024;

interface StateFile { path: string; mode: number; dataBase64: string }

/** A scheduled task as it moves to another computer: all of it, its key
 *  values too. It only ever travels sealed over the machine link. */
export interface ScriptPackage {
  version: 1;
  record: ScriptRecord;
  files: ScriptFile[];
  state: StateFile[];
  /** Its own files were too large to move. */
  stateLeftOut?: true;
  runtime: ScriptRuntimeState;
  rate: ScriptRateState;
  runs: ScriptRunRow[];
  held: ScriptHeldMessage[];
  keys: Record<string, string>;
}

export function packScript(script: ScriptPackage): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(script), "utf8"));
}

/** What another computer sent, checked before anything of it is written. */
export function unpackScript(bytes: Buffer, scriptId: string): ScriptPackage {
  const script = JSON.parse(gunzipSync(bytes, { maxOutputLength: PACKAGE_MAX_BYTES }).toString("utf8")) as ScriptPackage;
  if (script?.version !== 1 || script.record?.id !== scriptId || !script.record.approvedHash) throw new Error("The scheduled task did not arrive whole.");
  const { files } = validateScriptFiles(script.record.runtime, script.record.entry, script.files);
  const { chatIds } = script.record.permissions;
  const state = (Array.isArray(script.state) ? script.state : []).filter((file) => isInside(file.path) && typeof file.dataBase64 === "string");
  return {
    ...script,
    files,
    state,
    runs: Array.isArray(script.runs) ? script.runs : [],
    held: (Array.isArray(script.held) ? script.held : []).filter((message) => chatIds.includes(message.chatId)),
    keys: script.keys && typeof script.keys === "object" ? script.keys : {}
  };
}

/** A relative path that stays in its folder. */
function isInside(file: unknown): file is string {
  return typeof file === "string" && file.length > 0 && !path.isAbsolute(file) && !file.includes("\\") && !file.includes("\0") &&
    file.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** The task's own files, unless they are too many or too large to move. */
export async function readStateFiles(root: string): Promise<Pick<ScriptPackage, "state" | "stateLeftOut">> {
  const state: StateFile[] = [];
  let bytes = 0;
  const walk = async (dir: string): Promise<boolean> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!await walk(full)) return false;
      } else if (entry.isFile()) {
        const { mode, size } = await lstat(full);
        bytes += size;
        if (bytes > STATE_MAX_BYTES || state.length >= STATE_MAX_FILES) return false;
        state.push({ path: path.relative(root, full).split(path.sep).join("/"), mode: mode & 0o777, dataBase64: (await readFile(full)).toString("base64") });
      }
    }
    return true;
  };
  return await walk(root) ? { state } : { state: [], stateLeftOut: true };
}

/** The task's own files that keep their names on that system. Windows takes
 *  `a:b` for a hidden part of `a`, drops a dot or a space at the end, and
 *  names differing only in case are one file there, so neither fits. */
export function stateFilesThatFit(state: StateFile[], platform: NodeJS.Platform): StateFile[] {
  if (platform !== "win32") return state;
  const sameName = new Map<string, number>();
  for (const { path: name } of state) sameName.set(name.toLowerCase(), (sameName.get(name.toLowerCase()) ?? 0) + 1);
  return state.filter(({ path: name }) => sameName.get(name.toLowerCase()) === 1 && !/[<>:"|?*\u0000-\u001f]|[. ](?:\/|$)/.test(name));
}

export async function writeStateFiles(root: string, state: readonly StateFile[]): Promise<void> {
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const file of state) {
    const full = path.join(root, ...file.path.split("/"));
    await mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
    await writeFile(full, Buffer.from(file.dataBase64, "base64"), { mode: 0o600 });
    if (Number.isInteger(file.mode)) await chmod(full, (file.mode & 0o777) | 0o600);
  }
}
