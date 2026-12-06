import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  FILE_CHANGES_MAX_FILES,
  FILE_CHANGE_READ_MAX_BYTES,
  capFileChanges,
  countHunkLines,
  fileChangePatch,
  looksBinary,
  textBeforeEdits,
  type FileEdit,
  type ReportedFileEdit
} from "../../../../shared/fileChanges";
import type { ChatFileChange, ChatFileChanges } from "../../../../shared/types";
import { cliDisplayPath } from "../../cliToolActivity";

interface FileEdits {
  path: string;
  movedFrom?: string;
  edits: FileEdit[];
}

/** What a file is at the end of a turn: its text, gone, or not one to read. */
type FileAtEnd = { text: string } | { gone: true } | { unreadable: "too-large" | "binary" };

async function readFileAtEnd(filePath: string): Promise<FileAtEnd> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return { gone: true };
    if (info.size > FILE_CHANGE_READ_MAX_BYTES) return { unreadable: "too-large" };
    const text = (await readFile(filePath)).toString("utf8");
    return looksBinary(text) ? { unreadable: "binary" } : { text: text.replace(/^﻿/, "") };
  } catch {
    return { gone: true };
  }
}

/** The counts the edits themselves give, for a file whose patch cannot be made. */
function editCounts(edits: readonly FileEdit[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const edit of edits) {
    if (edit.kind === "hunks") {
      const counts = countHunkLines(edit.hunks);
      additions += counts.additions;
      deletions += counts.deletions;
    } else if (edit.kind === "replace") {
      additions += edit.newText ? edit.newText.split("\n").length : 0;
      deletions += edit.oldText ? edit.oldText.split("\n").length : 0;
    }
  }
  return { additions, deletions };
}

/**
 * The files one reply's turn changed, from the edits its CLI reported as it
 * made them (Claude Code's Edit and Write results, Codex's file changes, an
 * ACP agent's diffs), in the order they were first changed. At the turn's
 * end each file is read once and its edits are undone from the last, which
 * gives the file before the turn; the reply keeps the patch between the two
 * (shared/fileChanges.ts). It reads the files on the device that ran the
 * turn, so a cloud member's reply is made the same way on its machine.
 */
export class TurnFileEdits {
  private readonly files = new Map<string, FileEdits>();

  /** An edit its CLI reported (an absolute path: each CLI's reader makes it so). */
  add(reported: ReportedFileEdit): void {
    const filePath = path.resolve(reported.path);
    const movedFrom = reported.movedFrom ? path.resolve(reported.movedFrom) : undefined;
    // A moved file goes on as the file it was, under its new name.
    const earlier = movedFrom ? this.files.get(movedFrom) : undefined;
    if (earlier && movedFrom) {
      this.files.delete(movedFrom);
      this.files.set(filePath, { ...earlier, path: filePath, movedFrom: earlier.movedFrom ?? movedFrom });
    }
    const entry = this.files.get(filePath) ?? { path: filePath, ...(movedFrom ? { movedFrom } : {}), edits: [] };
    entry.edits.push(reported.edit);
    this.files.set(filePath, entry);
  }

  get size(): number {
    return this.files.size;
  }

  /** The edits of the part of this turn an earlier reply ended (its turn
   *  went on in this reply, after a message delivered now), before this
   *  reply's own: the reply that ends the turn lists the whole turn's files,
   *  as the CLI's turn changed them. */
  continueFrom(earlier: TurnFileEdits): void {
    const own = [...this.files.values()];
    this.files.clear();
    for (const entry of earlier.files.values()) this.files.set(entry.path, { ...entry, edits: [...entry.edits] });
    for (const entry of own) {
      const before = (entry.movedFrom ? this.files.get(entry.movedFrom) : undefined) ?? this.files.get(entry.path);
      if (!before) {
        this.files.set(entry.path, entry);
        continue;
      }
      this.files.delete(before.path);
      const movedFrom = before.movedFrom ?? entry.movedFrom;
      this.files.set(entry.path, { path: entry.path, ...(movedFrom ? { movedFrom } : {}), edits: [...before.edits, ...entry.edits] });
    }
  }

  /** The reply's file changes, read from the disk now; undefined when it
   *  changed none. Files past the number a reply keeps are not read. */
  async read(baseDir: string | undefined): Promise<ChatFileChanges | undefined> {
    const changes: ChatFileChange[] = [];
    let notRead = 0;
    for (const entry of this.files.values()) {
      if (changes.length >= FILE_CHANGES_MAX_FILES) {
        notRead += 1;
        continue;
      }
      const change = await this.changeOf(entry, baseDir);
      if (change) changes.push(change);
    }
    return capFileChanges(changes, notRead);
  }

  private async changeOf(entry: FileEdits, baseDir: string | undefined): Promise<ChatFileChange | undefined> {
    const atEnd = await readFileAtEnd(entry.path);
    const shown = {
      path: entry.path,
      displayPath: cliDisplayPath(entry.path, baseDir),
      ...(entry.movedFrom ? { previousPath: entry.movedFrom } : {})
    };
    if ("unreadable" in atEnd) {
      const created = entry.edits[0]?.kind === "create";
      return { ...shown, status: created ? "added" : "modified", ...editCounts(entry.edits), patchOmitted: atEnd.unreadable };
    }
    const after = "text" in atEnd ? atEnd.text : null;
    const before = textBeforeEdits(after, entry.edits);
    if (before === undefined) {
      // Something else changed the file meanwhile (a shell command, another
      // member): the edits' own counts, without a patch.
      const status = after === null ? "deleted" : entry.edits[0]?.kind === "create" ? "added" : "modified";
      return { ...shown, status, ...editCounts(entry.edits), patchOmitted: "unknown" };
    }
    if (before === null && after === null) return undefined; // made and removed in the same turn
    if (before !== null && after !== null && before === after && !entry.movedFrom) return undefined; // put back as it was
    const status = before === null ? "added" : after === null ? "deleted" : "modified";
    const made = await fileChangePatch(before, after);
    // A diff too long to make (a large rewrite): the edits' own counts.
    if (!made) return { ...shown, status, ...editCounts(entry.edits), patchOmitted: "too-large" };
    return { ...shown, status, additions: made.additions, deletions: made.deletions, ...(made.patch ? { patch: made.patch } : {}) };
  }
}
