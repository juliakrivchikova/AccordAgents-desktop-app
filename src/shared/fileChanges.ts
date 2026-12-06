import { applyPatch, formatPatch, OMIT_HEADERS, parsePatch, reversePatch, structuredPatch } from "diff";
import type { StructuredPatch, StructuredPatchHunk } from "diff";

import type { ChatFileChange, ChatFileChanges } from "./types/fileChanges";

/** The most files a reply keeps; the rest are counted (omittedFiles). */
export const FILE_CHANGES_MAX_FILES = 200;
/** The longest patch of one file a reply keeps. */
export const FILE_CHANGE_PATCH_MAX_CHARS = 60_000;
/** The patches of all a reply's files together; a file past it keeps its counts only. */
export const FILE_CHANGES_PATCH_BUDGET_CHARS = 200_000;
/** A file larger than this is not read to make its patch. */
export const FILE_CHANGE_READ_MAX_BYTES = 2 * 1024 * 1024;
/** How long the diff of one file may take; past it the file keeps the edits' own counts. */
export const FILE_CHANGE_DIFF_TIMEOUT_MS = 2_000;

/** One edit a CLI reported for a file, as it can be undone on the text the
 *  edit left: a patch's hunks (Claude Code's structuredPatch, a Codex file
 *  change's diff), a replaced text (an ACP diff: a fragment or the whole
 *  file), the file's creation (nothing was there before it) or its removal
 *  (with the text it had, when the CLI said). */
export type FileEdit =
  | { kind: "hunks"; hunks: StructuredPatchHunk[] }
  | { kind: "replace"; oldText: string; newText: string }
  | { kind: "create" }
  | { kind: "delete"; oldText?: string };

/** An edit as a CLI reported it during a turn (CliAgentOutputEvent.fileEdit). */
export interface ReportedFileEdit {
  /** The file (absolute, or relative to the folder the CLI runs in). */
  path: string;
  edit: FileEdit;
  /** The file was moved here from this path (a Codex move). */
  movedFrom?: string;
}

/** The text before an edit, from the text after it; undefined when the
 *  edit does not fit the text (something else changed the file meanwhile).
 *  A creation has no text before it (null). */
export function undoFileEdit(after: string, edit: FileEdit): string | null | undefined {
  if (edit.kind === "create") return null;
  if (edit.kind === "delete") return edit.oldText;
  if (edit.kind === "replace") {
    if (edit.newText === edit.oldText) return after;
    if (edit.newText === "") return undefined;
    const at = after.indexOf(edit.newText);
    // Not there, or there more than once: which one the edit made is not known.
    if (at < 0 || after.indexOf(edit.newText, at + 1) >= 0) return undefined;
    return after.slice(0, at) + edit.oldText + after.slice(at + edit.newText.length);
  }
  if (edit.hunks.length === 0) return after;
  const undone = applyPatch(after, reversePatch(patchOf(edit.hunks)));
  return undone === false ? undefined : undone;
}

/** The file before a turn's edits, from the file at the turn's end (null:
 *  gone): each edit undone from the last. null: the file did not exist
 *  before the turn; undefined: the edits could not be undone on this text. */
export function textBeforeEdits(after: string | null, edits: readonly FileEdit[]): string | null | undefined {
  // Its first edit made it: it was not there before the turn, whatever came after.
  if (edits[0]?.kind === "create") return null;
  let text: string | null = after;
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index]!;
    // Only a removal leaves no file; one gone otherwise went by other means.
    if (text === null && edit.kind !== "delete") return undefined;
    const before = undoFileEdit(text ?? "", edit);
    if (before === undefined) return undefined;
    // null: created here; an earlier removal may still say what it was.
    text = before;
  }
  return text;
}

/** The hunks of one unified diff of one file (a Codex file change's diff). */
export function hunksOfUnifiedDiff(diffText: string): StructuredPatchHunk[] | undefined {
  try {
    const [patch] = parsePatch(diffText);
    return patch?.hunks;
  } catch {
    return undefined;
  }
}

/** How many lines a set of hunks adds and removes. */
export function countHunkLines(hunks: readonly StructuredPatchHunk[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
  }
  return { additions, deletions };
}

/** The patch of a file from its text before a turn (null: it did not
 *  exist) to its text at the end (null: it is gone), with its counts. Made
 *  in steps that leave the event loop free; undefined when it takes longer
 *  than FILE_CHANGE_DIFF_TIMEOUT_MS (a large rewrite). */
export function fileChangePatch(before: string | null, after: string | null): Promise<{ patch: string; additions: number; deletions: number } | undefined> {
  return new Promise((resolve) => {
    structuredPatch("a", "b", before ?? "", after ?? "", undefined, undefined, {
      context: 3,
      timeout: FILE_CHANGE_DIFF_TIMEOUT_MS,
      callback: (patch) => {
        if (!patch) return resolve(undefined);
        resolve({ patch: patch.hunks.length ? formatPatch(patch, OMIT_HEADERS) : "", ...countHunkLines(patch.hunks) });
      }
    });
  });
}

/** The text a file had before the change a reply recorded, from its text
 *  now: the patch undone. undefined when the patch no longer fits (the file
 *  was changed since in the places the patch touched). */
export function textBeforeChange(current: string, patchText: string): string | undefined {
  const hunks = hunksOfUnifiedDiff(patchText);
  if (!hunks) return undefined;
  if (hunks.length === 0) return current;
  const undone = applyPatch(current, reversePatch(patchOf(hunks)));
  return undone === false ? undefined : undone;
}

/** The lines of a recorded patch, for a read-only view of it. */
export function fileChangeHunks(patchText: string | undefined): StructuredPatchHunk[] {
  return patchText ? hunksOfUnifiedDiff(patchText) ?? [] : [];
}

export function fileChangeTotals(changes: ChatFileChanges | undefined): { files: number; additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of changes?.files ?? []) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { files: (changes?.files.length ?? 0) + (changes?.omittedFiles ?? 0), additions, deletions };
}

/** The files a reply keeps: at most FILE_CHANGES_MAX_FILES, and patches
 *  within FILE_CHANGE_PATCH_MAX_CHARS each and FILE_CHANGES_PATCH_BUDGET_CHARS
 *  together (a file past them keeps its counts, marked too large). */
export function capFileChanges(files: readonly ChatFileChange[], notRead = 0): ChatFileChanges | undefined {
  if (files.length === 0) return undefined;
  const kept = files.slice(0, FILE_CHANGES_MAX_FILES);
  let budget = FILE_CHANGES_PATCH_BUDGET_CHARS;
  const capped = kept.map((file): ChatFileChange => {
    if (!file.patch) return file;
    if (file.patch.length > FILE_CHANGE_PATCH_MAX_CHARS || file.patch.length > budget) {
      const { patch: _patch, ...rest } = file;
      return { ...rest, patchOmitted: "too-large" };
    }
    budget -= file.patch.length;
    return file;
  });
  const omittedFiles = files.length - kept.length + notRead;
  return { files: capped, ...(omittedFiles > 0 ? { omittedFiles } : {}) };
}

/** A text that is not one to show as lines. */
export function looksBinary(text: string): boolean {
  return text.includes("\u0000");
}

function patchOf(hunks: StructuredPatchHunk[]): StructuredPatch {
  return { oldFileName: "a", newFileName: "b", oldHeader: undefined, newHeader: undefined, hunks };
}
