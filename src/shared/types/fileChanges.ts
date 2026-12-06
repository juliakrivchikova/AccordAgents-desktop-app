/** One file a member's turn changed, as its CLI reported the edits (Claude
 *  Code's Edit and Write results, Codex's file changes, an ACP agent's
 *  diffs): the reply's "N files changed" card and the side panel's Changes
 *  read it. A change made by a shell command is not in it, as in the CLIs'
 *  own change lists. Written by the device that ran the turn. */
export interface ChatFileChange {
  /** The file on the device that ran the turn (absolute). */
  path: string;
  /** What the card shows: relative to the member's folder when inside it. */
  displayPath: string;
  status: "added" | "modified" | "deleted";
  /** A file the turn moved: where it was (absolute). */
  previousPath?: string;
  additions: number;
  deletions: number;
  /** The turn's change as a unified diff (three lines of context), from the
   *  file before the turn to the file at its end. Absent when it was left
   *  out (`patchOmitted`). */
  patch?: string;
  /** Why there is no patch: larger than a reply keeps, a binary file, or
   *  edits that could not be put together (the file was changed meanwhile
   *  by something else). The counts are the edits' own then. */
  patchOmitted?: "too-large" | "binary" | "unknown";
}

/** The files one turn changed (ChatMessageMetadata.fileChanges), in the
 *  order they were first changed. */
export interface ChatFileChanges {
  files: ChatFileChange[];
  /** Files past the number a reply keeps. */
  omittedFiles?: number;
  /** Made on a machine (a cloud member's turn): the files are there, not on
   *  the computer. Its record id, when the machine knew it. */
  machine?: { id?: string };
}
