import { useCallback, useEffect, useMemo, useState } from "react";

import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
import { locatePassage, passageOf } from "../../../shared/documentText";
import type { EditedWords, Passage, PublishedArtifactReadResult, WordsRun } from "../../../shared/types";
import { isEdited, isWritten, standsNow, untouchedRuns, wordsInPlace } from "../../../shared/wordsEdit";
import { writtenPlace, type Letter } from "../../../shared/writtenText";

interface Place { from: number; to: number }

/** What the User does with the words of a paper's current version; none on an older one and an archived paper. */
export interface PaperEditing {
  /** Saves them as the next version; `onSaved` comes with that version on screen. Refused, the paper on screen is the current one. */
  reword: (words: EditedWords, onSaved: () => void) => Promise<void>;
  /** The whole text to edit, with this stretch of the content selected. */
  openWhole: (at?: Place) => void;
  /** Words stand open in their place, or no longer do: no member changes the paper meanwhile. */
  onField: (isOpen: boolean) => void;
}

/** Kept by the paper, one each. */
export interface WordsDraft extends EditedWords { artifactId: string }

const NONE: readonly WordsDraft[] = [];

/** The words of a paper being changed where they are read. */
export interface WordsEdit {
  /** The words she took. */
  passage: Passage;
  runs: readonly WordsRun[];
  /** Where they stand, and how each of them is drawn; absent while that place is gone. */
  field?: Place & { letters: readonly Letter[] };
  /** What she typed has no place any more: the text there was changed meanwhile. */
  isLost: boolean;
  isChanged: boolean;
  isSaving: boolean;
  /** Opened just now, not found as she left it. */
  isNew: boolean;
  /** Grows each time she is brought back to it. */
  called: number;
}

/**
 * Words the User changes in their place in a paper (wordsEdit.ts), kept as
 * every unsent draft is: another chat, a closed panel or a restart leaves
 * them where they were. A paper has one such edit at a time: while it holds
 * something, starting another brings her back to it.
 */
export function useWordsEdit(detail: PublishedArtifactReadResult, text: string, editing: PaperEditing | undefined) {
  const { summary: { id: artifactId, conversationId }, version: { content } } = detail;
  const [drafts, setDrafts] = useStoredDraft<readonly WordsDraft[]>(draftKey("words", `files:${conversationId}`), NONE, isEmptyDraftList);
  const [opened, setOpened] = useState<Passage>();
  const [isSaving, setSaving] = useState(false);
  const [called, setCalled] = useState(0);

  const draft = editing && drafts.find((item) => item.artifactId === artifactId);
  const isChanged = useMemo(() => Boolean(draft && isEdited(content, draft)), [draft, content]);
  const isNew = draft !== undefined && draft.passage === opened;
  const passage = draft && (isChanged || isNew) ? draft.passage : undefined;
  const field = useMemo(() => {
    const place = passage && standsNow({ text }, passage);
    const written = place && wordsInPlace(content, place);
    return written && { ...place, letters: written.letters.slice(place.from - written.at, place.to - written.at) };
  }, [passage, text, content]);

  const put = useCallback((next?: WordsDraft) => {
    setDrafts((current) => [...current.filter((item) => item.artifactId !== artifactId), ...(next ? [next] : [])]);
  }, [setDrafts, artifactId]);
  const close = (): void => {
    put();
    setCalled(0);
  };
  /** What was sent is there. Another chat and back meanwhile: what she typed since is hers still. */
  const saved = (sent: readonly WordsRun[]): void => {
    setDrafts((current) => current.filter((item) => item.artifactId !== artifactId || JSON.stringify(item.runs) !== JSON.stringify(sent)));
    setSaving(false);
    setCalled(0);
  };

  // Her own words stand there already: the server took them, though its answer never came.
  const isMade = Boolean(draft && passage && !field && isWritten({ text }, draft));
  useEffect(() => { if (isMade) put(); }, [isMade, put]);

  const isOpen = field !== undefined;
  const onField = editing?.onField;
  useEffect(() => {
    if (!isOpen || !onField) return undefined;
    onField(true);
    return () => onField(false);
  }, [isOpen, onField]);

  // While it is being saved, the version on its way takes its place.
  const isLost = isChanged && !isSaving && !isMade && !field;
  const edit: WordsEdit | undefined = draft && passage && (field || isLost)
    ? { passage, runs: draft.runs, field, isLost, isChanged, isSaving, isNew, called } : undefined;

  return {
    edit,
    /** Where what she typed is shown once the words are gone: where they stood. */
    place: edit?.isLost && passage ? locatePassage(text, passage).from : 0,
    /** Opens the words where they stand, or the whole text when they are in several of its paragraphs or not words alone. */
    start: ({ from, to }: Place): void => {
      if (edit?.isChanged) return setCalled(called + 1);
      const words = passageOf(text, from, to);
      if (!words) return;
      if (!wordsInPlace(content, words)) return editing?.openWhole(writtenPlace(content, words.from, words.to));
      setCalled(0);
      setOpened(words);
      put({ artifactId, passage: words, runs: untouchedRuns(text.slice(words.from, words.to)) });
    },
    type: (runs: WordsRun[]): void => { if (draft) put({ ...draft, runs }); },
    save: async (): Promise<void> => {
      if (!draft || !editing || !isChanged || isSaving) return;
      setSaving(true);
      try {
        await editing.reword({ passage: draft.passage, runs: draft.runs }, () => saved(draft.runs));
      } finally {
        setSaving(false);
      }
    },
    close
  };
}
