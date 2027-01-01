import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CheckIcon, EyeIcon, ImageIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import { useTabSlide } from "@/components/ui/use-tab-slide";
import { isPicture, pictureMarkdown } from "../../../shared/paperFiles";
import { t, useLocale } from "../../lib/i18n";
import { insertInto } from "../../lib/insert-text";
import { IconButton } from "../primitives";
import { PaperText } from "./decision-card";
import { FilePicker, PaperFilesList } from "./paper-files-list";
import type { PaperFiles } from "./use-paper-files";

const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml";

/** Pictures where the caret stands: within a line as they are, at its edge in a paragraph of their own. */
export function placedPictures(text: string, start: number, end: number, pictures: string): string {
  const [before, after] = [text.slice(0, start), text.slice(end)];
  const isWithinLine = /\S[^\n]*$/.test(before) && /^[^\n]*\S/.test(after);
  if (isWithinLine) return pictures;
  const over = !before.trim() ? 0 : 2 - /\n{0,2}$/.exec(before)![0].length;
  const under = !after.trim() ? 0 : 2 - /^\n{0,2}/.exec(after)![0].length;
  return `${"\n".repeat(over)}${pictures}${"\n".repeat(under)}`;
}

/** The text of a paper being written into its next version, with its files. */
export function ArtifactRevisionSurface({ baseVersion, isIntoDraft, initialContent, selected, files, busy, onCancel, onSubmit }: {
  baseVersion: number;
  /** Saved, it is not out yet: it goes into the paper's Draft, which she publishes herself. */
  isIntoDraft: boolean;
  initialContent: string;
  /** What the User selected where she read it: she goes on there. */
  selected?: { from: number; to: number };
  files: PaperFiles;
  busy: boolean;
  onCancel: () => void;
  /** True once saved: the edit is closed then. */
  onSubmit: (content: string, note: string | undefined) => Promise<boolean>;
}): JSX.Element {
  useLocale();
  // A newer version may come meanwhile; the edit is of this one.
  const [initial] = useState(initialContent);
  const [content, setContent] = useState(initial);
  const [note, setNote] = useState("");
  // Preview renders the unsaved edit; it never leaves revise mode or drops the edit.
  const [preview, setPreview] = useState(false);
  const modeTabs = useTabSlide<HTMLDivElement>(preview ? "preview" : "edit");
  const field = useRef<HTMLTextAreaElement>(null);
  const wasInField = useRef(false);
  useLayoutEffect(() => {
    const { current } = field;
    if (!current || !selected) return;
    // The field counts every line break as one.
    const placeOf = (place: number): number => initial.slice(0, place).replace(/\r\n?/g, "\n").length;
    const { value } = current;
    // How far down it stands: as high as the text before its end is.
    current.value = value.slice(0, placeOf(selected.to));
    const ends = current.scrollHeight;
    current.value = value;
    current.setSelectionRange(placeOf(selected.from), placeOf(selected.to));
    current.focus({ preventScroll: true });
    if (ends > current.clientHeight) current.scrollTop = ends - current.clientHeight / 2;
  }, []);

  // However the edit is left, its files go with it, unless it is saved.
  const isSaved = useRef(false);
  const endEdit = useRef(files.endEdit);
  endEdit.current = files.endEdit;
  useEffect(() => () => { if (!isSaved.current) void endEdit.current(false); }, []);

  const save = async (): Promise<void> => {
    const isOnlyFiles = files.isEdited && content === initial && !note.trim();
    isSaved.current = true;
    // Files belong to no version: the text and its signatures stay as they are.
    if (!isOnlyFiles && !(await onSubmit(content, note.trim() ? note : undefined))) {
      isSaved.current = false;
      return;
    }
    if (isOnlyFiles) onCancel();
    await endEdit.current(true);
  };

  const addPictures = async (chosen: File[]): Promise<void> => {
    const pictures = (await files.add(chosen, true)).filter(isPicture);
    const text = field.current;
    if (!text || !pictures.length) return;
    // Nobody put the caret in it yet: under the text.
    const [start, end] = wasInField.current ? [text.selectionStart, text.selectionEnd] : [text.value.length, text.value.length];
    text.focus({ preventScroll: true });
    insertInto(text, start, end, placedPictures(text.value, start, end, pictures.map(({ filename }) => pictureMarkdown(filename)).join("\n\n")));
  };

  return (
    <div className="artifact-content-surface artifact-edit-surface" data-testid="artifact-revision-content">
      <div className="artifact-content-fabs artifact-edit-fabs">
        {!preview && (
          <FilePicker accept={PICTURE_TYPES} onPick={(chosen) => void addPictures(chosen)}>
            {(open) => <IconButton floating label={t("Add picture")} tooltip={t("Add picture")} icon={ImageIcon} onClick={open} />}
          </FilePicker>
        )}
        <div ref={modeTabs} className="artifact-fab-segment" role="tablist" aria-label={t("Paper edit mode")}>
          <button
            type="button"
            className={preview ? "is-selected" : undefined}
            role="tab"
            aria-selected={preview}
            data-testid="artifact-revise-preview-toggle"
            onClick={() => setPreview(true)}
          >
            <EyeIcon size={14} aria-hidden /> {t("Preview")}
          </button>
          <button
            type="button"
            className={!preview ? "is-selected" : undefined}
            role="tab"
            aria-selected={!preview}
            data-testid="artifact-revise-edit-toggle"
            onClick={() => setPreview(false)}
          >
            <PencilSimpleIcon size={14} aria-hidden /> {t("Edit")}
          </button>
        </div>
        <IconButton floating label={t("Cancel editing")} icon={XIcon} onClick={onCancel} />
        <IconButton
          floating
          label={isIntoDraft ? t("Save to the draft") : t("Save as v{version}", { version: baseVersion + 1 })}
          tooltip={isIntoDraft ? t("Save to the draft") : undefined}
          icon={CheckIcon}
          disabled={busy || !content || files.adding.length > 0}
          onClick={() => void save()}
        />
      </div>
      {preview && (
        <div className="artifact-content-markdown" data-testid="artifact-revise-preview">
          {content.trim()
            ? <PaperText content={content} />
            : <span className="artifact-revise-preview-empty">{t("Nothing to preview yet.")}</span>}
        </div>
      )}
      {/* Hidden rather than unmounted so undo history, caret and scroll survive Preview. */}
      <textarea
        ref={field}
        id="artifact-revise-content"
        className="artifact-content-edit-textarea"
        aria-label={isIntoDraft ? t("Paper content for the draft") : t("Paper content for v{version}", { version: baseVersion + 1 })}
        hidden={preview}
        data-unsaved={content !== initial || files.isEdited || undefined}
        value={content}
        onFocus={() => { wasInField.current = true; }}
        onChange={(event) => setContent(event.target.value)}
      />
      <PaperFilesList content={content} files={files.files} adding={files.adding} onAdd={(chosen) => void files.add(chosen, true)} onRemove={files.takeOut} />
      <label className="artifact-revision-note">
        <span>{t("Revision note")}</span>
        <input
          value={note}
          aria-label={t("Revision note")}
          placeholder={t("Optional")}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
    </div>
  );
}
