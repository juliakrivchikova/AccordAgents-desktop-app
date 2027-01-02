import { useCallback } from "react";

import type { ArtifactReadResult } from "../../../shared/types";
import { draftKey, useStoredDraft } from "../../app/composer-draft-store";

/** The version an edit of the whole text was begun on. */
export interface EditBase {
  version: number;
  versionEventId?: string;
  contentHash?: string;
}

export const editBaseOf = ({ version, versionEventId, contentHash }: Required<EditBase>): EditBase => ({ version, versionEventId, contentHash });

/** The text of a paper as the User rewrites it with the pencil. */
export interface TextEdit {
  content: string;
  note: string;
  base: EditBase;
  /** The files it put into the paper. Given up, it takes them along. */
  added: readonly string[];
  /** The ones it takes out once it is saved. */
  out: readonly string[];
}

/** The class of the field it is written in: each open paper has its own. */
export const REVISED_TEXT = "artifact-content-edit-textarea";

const isNone = (edit: TextEdit | undefined): boolean => edit === undefined;

/**
 * Her edit of a paper's text, from the first letter until she saves it or
 * gives it up, kept as every unsent draft is: a closed panel or window, a tab
 * taken to another one or a restart leaves it where it was (the User's rule
 * for what she types; for this text since 2027-01-02).
 */
export function useTextEdit(detail: ArtifactReadResult | undefined, base: EditBase) {
  const { id, conversationId } = detail?.summary ?? {};
  const [edit, setEdit] = useStoredDraft<TextEdit | undefined>(id === undefined ? undefined : draftKey("words", `paper:${conversationId}:${id}`), undefined, isNone);
  const shown = detail?.lifecycle === "published" && detail.version.version === detail.summary.headVersion ? detail.version.content : "";
  const change = useCallback((next: (edit: TextEdit) => Partial<TextEdit>) => {
    setEdit((current) => {
      const now = current ?? { content: shown, note: "", base, added: [], out: [] };
      return { ...now, ...next(now) };
    });
  }, [setEdit, shown, base]);
  const drop = useCallback(() => setEdit(undefined), [setEdit]);
  return { edit, change, drop };
}
