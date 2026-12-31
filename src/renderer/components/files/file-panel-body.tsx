import { lazy, Suspense, useContext, useMemo } from "react";

import { fileBasename } from "../../../shared/filePreview";
import { isAnchoredFilePath } from "../../../shared/localFilePath";
import type { ChatFileChange } from "../../../shared/types";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { LocalFileLinkContext, type FileLinkRef } from "../content/local-file-link";
import { CsvTable } from "./csv-table";
import type { FilePanelMode } from "./file-panel-toolbar";
import type { FileDocument } from "./use-file-document";
import { ImageViewer } from "./image-viewer";
import { PdfView } from "./pdf-view";
import { RecordedPatchView } from "./recorded-patch-view";
import { Delayed } from "@/components/ui/delayed";

// CodeMirror loads the first time a file is shown, not with the app.
const CodeEditor = lazy(() => import("./code-editor"));

function joinRelative(directory: string, relative: string): string {
  const parts = directory.split("/");
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/") || "/";
}

/** Links inside a Markdown file point next to the file, not at the project root. */
function MarkdownBesideFile(props: { text: string; absolutePath: string }): JSX.Element {
  const outer = useContext(LocalFileLinkContext);
  // A file's path on Windows has no slash at all, on a drive or a share (\\wsl.localhost\…).
  const absolutePath = props.absolutePath.includes("/") ? props.absolutePath : props.absolutePath.replace(/\\/g, "/");
  const directory = absolutePath.slice(0, absolutePath.lastIndexOf("/")) || "/";
  const value = useMemo(() => ({
    ...outer,
    requestOpenFile: outer.requestOpenFile
      ? (ref: FileLinkRef) => outer.requestOpenFile?.({
        ...ref,
        path: isAnchoredFilePath(ref.path) ? ref.path : joinRelative(directory, ref.path)
      })
      : undefined
  }), [directory, outer]);
  return (
    <LocalFileLinkContext.Provider value={value}>
      <div className="file-markdown-preview artifact-content-markdown">
        <MarkdownText content={props.text} />
      </div>
    </LocalFileLinkContext.Provider>
  );
}

/** Why a change shows as the reply recorded it rather than in the file. */
function recordedChangeNote(change: ChatFileChange, document: FileDocument): string | undefined {
  if (change.status === "deleted") return t("This change deleted the file.");
  if (document.status === "error" || document.deleted) return t("The file is no longer on disk. This is the change as the reply recorded it.");
  const preview = document.preview;
  if (preview?.tooLarge || preview?.truncated) return t("The file is too large to show the change in it. This is the change as the reply recorded it.");
  if (typeof preview?.text !== "string") return t("This is the change as the reply recorded it.");
  return t("The file has changed since in the same places. This is the change as the reply recorded it.");
}

/** A change the file itself cannot show: the reply's record of it, read-only. */
export const RecordedChange = (props: { change: ChatFileChange; note?: string; rowLimit?: number }): JSX.Element => {
  useLocale();
  const { change } = props;
  return (
    <div className="file-recorded-change">
      {props.note && <p className="file-panel-note">{props.note}</p>}
      {change.patch
        ? <RecordedPatchView patch={change.patch} filename={change.displayPath} rowLimit={props.rowLimit} />
        : <p className="file-panel-message">{change.patchOmitted === "too-large" ? t("This change is too large to keep with the reply.") : t("This change has no lines to show.")}</p>}
    </div>
  );
};

/** Shows the file the way the panel's toolbar chose; text kinds edit through the shared buffer. */
export function FilePanelBody(props: {
  document: FileDocument;
  mode: FilePanelMode;
  line?: number;
  column?: number;
  /** Opened from a reply's changes: the change, and the file before it when the file still fits it. */
  change?: ChatFileChange;
  original?: string;
}): JSX.Element {
  useLocale();
  const { document, change } = props;
  const preview = document.preview;

  if (change && (document.status === "error" || (props.mode === "changes" && props.original === undefined && document.status === "ready"))) {
    return <RecordedChange change={change} note={recordedChangeNote(change, document)} />;
  }
  if (document.status === "loading" && !preview) {
    return <Delayed><p className="file-panel-message">{t("Loading…")}</p></Delayed>;
  }
  if (document.status === "error" || !preview) {
    return <p className="file-panel-message" role="alert">{document.error ? tMessage(document.error) : t("This file could not be opened.")}</p>;
  }
  if (preview.kind === "unsupported") {
    return <p className="file-panel-message">{t("This kind of file is not shown in the panel. Use “Open in…” at the top.")}</p>;
  }
  if (preview.tooLarge) {
    return (
      <p className="file-panel-message">
        {t("This file is too large to show in the panel ({size} MB). Use “Open in…” at the top.", {
          size: Math.round(preview.size / 1024 / 1024)
        })}
      </p>
    );
  }

  const name = fileBasename(preview.realPath);
  const text = document.buffer?.text ?? preview.text ?? "";
  if (props.mode !== "view") {
    // Changes and Edit are one editor: switching keeps its place and undo.
    return (
      <Suspense fallback={<Delayed><p className="file-panel-message">{t("Loading editor…")}</p></Delayed>}>
        <CodeEditor
          key={preview.realPath}
          text={text}
          filename={name}
          readOnly={!preview.editable || Boolean(document.buffer?.conflict) || document.deleted}
          line={props.line}
          column={props.column}
          onChange={document.edit}
          onSave={document.saveNow}
          original={props.original}
          changes={props.original === undefined ? undefined : props.mode === "changes" ? "inline" : "gutter"}
        />
      </Suspense>
    );
  }

  switch (preview.kind) {
    case "image":
      return <ImageViewer src={`${preview.url ?? ""}?r=${document.revision}`} alt={name} />;
    case "pdf":
      return preview.data ? <PdfView data={preview.data} revision={document.revision} /> : <p className="file-panel-message">{t("This PDF could not be read.")}</p>;
    case "html":
      return preview.url ? (
        <iframe
          key={`${preview.realPath}:${document.revision}`}
          className="file-html-frame"
          src={preview.url}
          title={name}
          // Scripts run, but in an opaque origin: no access to the app, its bridge or other files.
          sandbox="allow-scripts allow-forms allow-popups"
          referrerPolicy="no-referrer"
          data-testid="file-html-frame"
        />
      ) : <p className="file-panel-message">{t("This page could not be shown.")}</p>;
    case "markdown":
      return <MarkdownBesideFile text={text} absolutePath={preview.absolutePath} />;
    case "csv":
      return <CsvTable text={text} filename={name} partial={preview.truncated} />;
    default:
      return <p className="file-panel-message">{t("This file has no view of its own.")}</p>;
  }
}
