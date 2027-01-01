import { useState } from "react";

import { FILE_PREVIEW_MARKDOWN_RENDER_LIMIT } from "../../../shared/filePreview";
import { textBeforeChange } from "../../../shared/fileChanges";
import type { ChatFileChange, FilePreview } from "../../../shared/types";
import type { PanelFileTarget } from "../artifacts/use-artifacts";
import type { FilePanelMode } from "./file-panel-toolbar";
import type { FileDocument } from "./use-file-document";

/** The ways a file of this kind shows: View for what reads as something
 *  else (Markdown, a page, a table, a picture, a PDF), Edit for text, and
 *  Changes when it was opened from a reply's change that has lines. */
export function filePanelModes(kind: FilePreview["kind"] | undefined, change: ChatFileChange | undefined): FilePanelMode[] {
  const modes: FilePanelMode[] = [];
  if (change?.patch) modes.push("changes");
  if (kind === "markdown" || kind === "html" || kind === "csv" || kind === "image" || kind === "pdf") modes.push("view");
  if (kind === "text" || kind === "markdown" || kind === "html" || kind === "csv") modes.push("edit");
  return modes;
}

function defaultMode(modes: readonly FilePanelMode[], preview: FilePreview | undefined, line: number | undefined): FilePanelMode {
  // A link to a line shows the text at that line; a very large Markdown file
  // opens as text too (decided before the first render, not after it).
  const textFirst = Boolean(line) || (preview?.kind === "markdown" && preview.size > FILE_PREVIEW_MARKDOWN_RENDER_LIMIT);
  if (textFirst && modes.includes("edit")) return "edit";
  return modes[0] ?? "edit";
}

/**
 * How the panel shows its file, and the file as it was before the reply's
 * change. The file before is worked out once, from the file as first read:
 * edits made here afterwards then show as changes too, and an edit never
 * makes the change disappear.
 */
export function useFilePanelMode(document: FileDocument, { line, press }: Pick<PanelFileTarget, "line" | "press">, change: ChatFileChange | undefined): {
  modes: FilePanelMode[];
  mode: FilePanelMode;
  setMode: (mode: FilePanelMode) => void;
  original?: string;
} {
  const preview = document.preview;
  const modes = filePanelModes(preview?.kind ?? (change ? undefined : "text"), change);
  const [chosen, setChosen] = useState<{ line?: number; press?: number; mode: FilePanelMode } | undefined>();
  const [before, setBefore] = useState<{ original?: string } | undefined>();
  if (!before && change?.patch && document.status === "ready" && typeof preview?.text === "string" && !preview.truncated) {
    setBefore({ original: textBeforeChange(preview.text, change.patch) });
  }
  const mode = chosen && chosen.line === line && chosen.press === press && modes.includes(chosen.mode) ? chosen.mode : defaultMode(modes, preview, line);
  return {
    modes,
    mode,
    setMode: (next) => setChosen({ line, press, mode: next }),
    ...(before?.original !== undefined ? { original: before.original } : {})
  };
}
