import { useId, useLayoutEffect, useRef, useState } from "react";
import { CheckIcon, EyeIcon, ImageIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { useTabSlide } from "@/components/ui/use-tab-slide";
import { locatePassage, passageOf } from "../../../shared/documentText";
import { isPicture, pictureMarkdown } from "../../../shared/paperFiles";
import type { PublishedArtifactReadResult } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { insertInto } from "../../lib/insert-text";
import { dropSpeaking, endSpeaking, useFieldDictation, useSendSpoken } from "../chat/speaking-field";
import { SpeechToTextButton } from "../chat/speech-to-text-button";
import { IconButton } from "../primitives";
import { PaperText } from "./decision-card";
import { LockedLines } from "./locked-lines";
import { FilePicker, PaperFilesList } from "./paper-files-list";
import type { PaperFiles } from "./use-paper-files";
import { REVISED_TEXT, useTextEdit, type EditBase } from "./use-text-edit";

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

interface Place { from: number; to: number }

/** Where what she selected in the paper stands in an edit of it she began before: once those words are gone, where they were, with nothing selected. */
export function placeInEdit(edit: string, read: string, selected: Place): Place {
  const passage = edit === read ? undefined : passageOf(read, selected.from, selected.to);
  if (!passage) return selected;
  const { from, to, found } = locatePassage(edit, passage);
  return { from, to: found ? to : from };
}

interface ArtifactRevisionSurfaceProps {
  /** The text it is an edit of, as it is now. */
  detail: PublishedArtifactReadResult;
  base: EditBase;
  /** What the User selected where she read it: she goes on there. */
  selected?: Place;
  files: PaperFiles;
  busy: boolean;
  /** In the window of papers: the buttons in a row over the text, and what she locked marked in it. */
  isWide?: boolean;
  onCancel: () => void;
  /** True once saved: the edit is closed then. */
  onSubmit: (content: string, note: string | undefined) => Promise<boolean>;
}

/** The text of a paper being written into its next version, with its files. */
export function ArtifactRevisionSurface({ detail, base, selected, files, busy, isWide = false, onCancel, onSubmit }: ArtifactRevisionSurfaceProps): JSX.Element {
  useLocale();
  // Saved, it is not out yet: it goes into the paper's Draft, which she publishes herself.
  const isIntoDraft = Boolean(detail.summary.paper);
  // A newer version may come meanwhile; the edit is of this one.
  const [initial] = useState(detail.version.version === detail.summary.headVersion ? detail.version.content : "");
  const { edit, change, drop } = useTextEdit(detail, base);
  const { content, note } = edit ?? { content: initial, note: "" };
  // Preview renders the unsaved edit; it never leaves revise mode or drops the edit.
  const [preview, setPreview] = useState(false);
  const modeTabs = useTabSlide<HTMLDivElement>(preview ? "preview" : "edit");
  const field = useRef<HTMLTextAreaElement>(null);
  const wasInField = useRef(false);
  useLayoutEffect(() => {
    const { current } = field;
    if (!current || !selected) return;
    // The field counts every line break as one.
    const placeOf = (place: number): number => content.slice(0, place).replace(/\r\n?/g, "\n").length;
    const { from, to } = placeInEdit(content, initial, selected);
    const { value } = current;
    // How far down it stands: as high as the text before its end is.
    current.value = value.slice(0, placeOf(to));
    const ends = current.scrollHeight;
    current.value = value;
    current.setSelectionRange(placeOf(from), placeOf(to));
    current.focus({ preventScroll: true });
    // In the window of papers it stands as high as its text, and what is around it scrolls.
    const scroller = current.closest(".artifact-edit-scroll") ?? current;
    if (ends > scroller.clientHeight) scroller.scrollTop = ends - scroller.clientHeight / 2;
  }, []);

  const save = async (): Promise<void> => {
    const isOnlyFiles = files.isEdited && content === initial && !note.trim();
    // Files belong to no version: the text and its signatures stay as they are.
    if (!isOnlyFiles && !(await onSubmit(content, note.trim() ? note : undefined))) return;
    if (isOnlyFiles) onCancel();
    await files.endEdit(true);
    drop();
  };
  const giveUp = (): void => {
    dropSpeaking(name);
    // Its files go with it.
    void files.endEdit(false);
    drop();
    onCancel();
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

  const name = useId();
  const dictation = useFieldDictation({ names: [name], field, value: content, onChange: (next) => change(() => ({ content: next })), onLate: (add) => change((now) => ({ content: add(now.content) })) });
  const spoken = useSendSpoken(name, () => void save());
  const canSave = !busy && Boolean(content) && files.adding.length === 0;
  const pictureButton = !preview && (
    <FilePicker accept={PICTURE_TYPES} onPick={(chosen) => void addPictures(chosen)}>
      {(open) => <IconButton floating={!isWide} label={t("Add picture")} tooltip={t("Add picture")} icon={ImageIcon} onClick={open} />}
    </FilePicker>
  );
  const microphone = !preview && <SpeechToTextButton dictation={dictation} disabled={busy} />;
  const tabs = (
    <div ref={modeTabs} className="artifact-fab-segment" role="tablist" aria-label={t("Paper edit mode")}>
      <button type="button" className={preview ? "is-selected" : undefined} role="tab" aria-selected={preview} data-testid="artifact-revise-preview-toggle" onClick={() => { void endSpeaking(name); setPreview(true); }}>
        <EyeIcon size={14} aria-hidden /> {t("Preview")}
      </button>
      <button type="button" className={!preview ? "is-selected" : undefined} role="tab" aria-selected={!preview} data-testid="artifact-revise-edit-toggle" onClick={() => setPreview(false)}>
        <PencilSimpleIcon size={14} aria-hidden /> {t("Edit")}
      </button>
    </div>
  );
  const shownText = preview && (
    <div className="artifact-content-markdown" data-testid="artifact-revise-preview">
      {content.trim()
        ? <PaperText content={content} />
        : <span className="artifact-revise-preview-empty">{t("Nothing to preview yet.")}</span>}
    </div>
  );
  // Hidden rather than unmounted so undo history, caret and scroll survive Preview.
  const textField = (
    <textarea
      ref={field}
      className={REVISED_TEXT}
      aria-label={isIntoDraft ? t("Paper content for the draft") : t("Paper content for v{version}", { version: base.version + 1 })}
      hidden={preview}
      data-unsaved={content !== initial || files.isEdited || undefined}
      value={content}
      onFocus={() => { wasInField.current = true; }}
      onChange={({ target: { value } }) => change(() => ({ content: value }))}
    />
  );
  const fileList = <PaperFilesList content={content} files={files.files} adding={files.adding} onAdd={(chosen) => void files.add(chosen, true)} onRemove={files.takeOut} />;
  const noteField = (
    <label className="artifact-revision-note">
      <span>{t("Revision note")}</span>
      <input value={note} aria-label={t("Revision note")} placeholder={t("Optional")} onChange={({ target: { value } }) => change(() => ({ note: value }))} />
    </label>
  );
  if (isWide) {
    return (
      <div className="artifact-content-surface artifact-edit-surface is-wide" data-testid="artifact-revision-content">
        <div className="artifact-edit-strip">
          {tabs}
          {pictureButton}
          {microphone}
          <Button type="button" variant="ghost" size="sm" className="ml-auto text-ui-text-2" onClick={giveUp}>{t("Cancel")}</Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={spoken.send}>{t("Save")}</Button>
        </div>
        <div className="artifact-edit-scroll">
          {shownText}
          <div className="artifact-edit-text" hidden={preview}>
            <LockedLines content={content} locks={detail.locks} />
            {textField}
          </div>
          {fileList}
        </div>
        {noteField}
      </div>
    );
  }
  const saving = isIntoDraft ? t("Save to the draft") : t("Save as v{version}", { version: base.version + 1 });
  return (
    <div className="artifact-content-surface artifact-edit-surface" data-testid="artifact-revision-content">
      <div className="artifact-content-fabs artifact-edit-fabs">
        {microphone}
        {pictureButton}
        {tabs}
        <IconButton floating label={t("Cancel editing")} icon={XIcon} onClick={giveUp} />
        <IconButton floating label={saving} tooltip={isIntoDraft ? saving : undefined} icon={CheckIcon} disabled={!canSave} onClick={spoken.send} />
      </div>
      {shownText}
      {textField}
      {fileList}
      {noteField}
    </div>
  );
}
