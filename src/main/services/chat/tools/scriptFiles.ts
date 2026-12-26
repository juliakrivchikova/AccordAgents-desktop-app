import type { ScriptFile } from "../../../../shared/scripts";
import { SCRIPT_MAX_FILES, SCRIPT_MAX_FILES_BYTES } from "../../../../shared/scripts";
import { readMemberFile, resolveMemberFile } from "./memberFiles";

/** A proposed change with its code as text: a file the member named
 *  (`fromFile`) instead of sending is read here, on the member's own host,
 *  once, so the card shows and the approval binds exactly what was read.
 *  Anything else is left for the task service to check. */
export async function withScriptFilesRead(rawRequest: unknown, repoPath: string | undefined): Promise<unknown> {
  const files = (rawRequest as { files?: unknown } | undefined)?.files;
  if (!Array.isArray(files) || files.length > SCRIPT_MAX_FILES || !files.some(namesFile)) return rawRequest;
  const read: unknown[] = [];
  for (const file of files) read.push(namesFile(file) ? await readScriptFile(file, repoPath) : file);
  return { ...(rawRequest as object), files: read };
}

function namesFile(file: unknown): file is { path: string; fromFile: string; content?: unknown } {
  return Boolean(file && typeof file === "object" && (file as { fromFile?: unknown }).fromFile !== undefined);
}

async function readScriptFile(file: { path: string; fromFile: string; content?: unknown }, repoPath: string | undefined): Promise<ScriptFile> {
  const fromFile = typeof file.fromFile === "string" ? file.fromFile.trim() : "";
  if (!fromFile) throw new Error("fromFile names the file that holds the code.");
  if (file.content !== undefined) throw new Error(`Send the code of ${file.path || fromFile} as content or name its file in fromFile, not both.`);
  try {
    const bytes = await readMemberFile(await resolveMemberFile(fromFile, repoPath), repoPath, SCRIPT_MAX_FILES_BYTES,
      `A script's files total at most ${SCRIPT_MAX_FILES_BYTES / 1024} KB.`);
    return { path: file.path, content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch (error) {
    if (error instanceof TypeError) throw new Error(`${fromFile} is not a UTF-8 text file.`);
    throw new Error(`${fromFile}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
