import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { CHAT_FILE_MAX_BYTES } from "../../../shared/chatAttachments";
import type { ArtifactError, ArtifactFile, ArtifactReadResult } from "../../../shared/types";
import { t, tMessage } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { readFileAsBase64 } from "../../lib/read-file";
import { formatBytes } from "../chat/chat-format";
import { useTextEdit, type EditBase } from "./use-text-edit";

/** A file on its way into the paper. */
export interface AddingFile {
  id: string;
  artifactId: string;
  filename: string;
}

/** The files of the paper in the panel and what the User does with them. */
export interface PaperFiles {
  files: readonly ArtifactFile[];
  adding: readonly AddingFile[];
  /** The ones that are in the paper now. `isEdit`: with the edit of its text, which may still be given up. */
  add: (chosen: readonly File[], isEdit?: boolean) => Promise<ArtifactFile[]>;
  /** The edit of the text has files of its own: some added, some taken out. */
  isEdited: boolean;
  /** Out of the paper once the edit is saved. */
  takeOut: (fileId: string) => void;
  /** Saved: what was taken out goes for good. Given up: it is back, and what the edit added goes. */
  endEdit: (isSaved: boolean) => Promise<void>;
}

const NO_FILES: readonly ArtifactFile[] = [];
const NO_IDS: readonly string[] = [];
const without = <Item>(items: readonly Item[], gone: readonly Item[]): readonly Item[] => items.filter((item) => !gone.includes(item));

export function usePaperFiles({ conversationId, detail, editBase, clearTransient, setDetail, setError }: {
  conversationId: string;
  detail: ArtifactReadResult | undefined;
  editBase: EditBase;
  clearTransient: () => void;
  setDetail: Dispatch<SetStateAction<ArtifactReadResult | undefined>>;
  setError: Dispatch<SetStateAction<ArtifactError | undefined>>;
}): PaperFiles {
  const artifactId = detail?.summary.id;
  const held = (detail?.lifecycle === "published" && detail.files) || NO_FILES;
  const [adding, setAdding] = useState<readonly AddingFile[]>([]);
  const { edit: textEdit, change: changeEdit } = useTextEdit(detail, editBase);
  const { added, out } = textEdit ?? { added: NO_IDS, out: NO_IDS };
  // Of the edits of a text, the one that is open.
  const edit = useRef(0);

  const change = (id: string, next: (files: readonly ArtifactFile[]) => readonly ArtifactFile[]): void =>
    setDetail((current) => (current?.lifecycle === "published" && current.summary.id === id ? { ...current, files: [...next(current.files ?? NO_FILES)] } : current));

  const addOne = async (id: string, file: File): Promise<ArtifactFile | string> => {
    if (file.size > CHAT_FILE_MAX_BYTES) return t("“{name}” is over {size}.", { name: file.name, size: formatBytes(CHAT_FILE_MAX_BYTES) });
    try {
      const dataBase64 = await readFileAsBase64(file);
      const result = await window.consensus.addArtifactFile({ conversationId, artifactId: id, file: { filename: file.name, mimeType: file.type, dataBase64 } });
      return result.ok ? result.value.file : tMessage(result.error.message);
    } catch (cause) {
      return tMessage(cleanIpcError(cause));
    }
  };

  const remove = async (id: string, fileId: string): Promise<string | undefined> => {
    try {
      const result = await window.consensus.removeArtifactFile({ conversationId, artifactId: id, fileId });
      if (!result.ok) return tMessage(result.error.message);
      change(id, (files) => files.filter((file) => file.id !== fileId));
      return undefined;
    } catch (cause) {
      return tMessage(cleanIpcError(cause));
    }
  };

  const add = async (chosen: readonly File[], isEdit = false): Promise<ArtifactFile[]> => {
    if (!artifactId || !chosen.length) return [];
    clearTransient();
    const waiting = chosen.map((file) => ({ id: crypto.randomUUID(), artifactId, filename: file.name, file }));
    setAdding((current) => [...current, ...waiting]);
    const kept: ArtifactFile[] = [];
    const problems: string[] = [];
    const startedIn = edit.current;
    const isGivenUp = (): boolean => isEdit && edit.current !== startedIn;
    for (const item of waiting) {
      const result = isGivenUp() ? undefined : await addOne(artifactId, item.file);
      // The same file added again is the one the paper had: the edit does not take that one back.
      const isNew = typeof result === "object" && !held.some(({ id }) => id === result.id);
      if (typeof result === "string") problems.push(result);
      else if (result && isGivenUp()) {
        if (isNew) await remove(artifactId, result.id);
      } else if (result) {
        kept.push(result);
        change(artifactId, (files) => [...files.filter(({ id }) => id !== result.id), result]);
        if (isEdit) changeEdit((now) => ({ added: isNew ? [...now.added, result.id] : now.added, out: without(now.out, [result.id]) }));
      }
      setAdding((current) => current.filter(({ id }) => id !== item.id));
    }
    if (problems.length) setError({ code: "invalid_request", message: problems.join(" ") });
    return kept;
  };

  const endEdit = async (isSaved: boolean): Promise<void> => {
    const gone = isSaved ? out : added;
    edit.current += 1;
    if (!artifactId) return;
    const problems: string[] = [];
    for (const fileId of gone) {
      const problem = await remove(artifactId, fileId);
      if (problem) problems.push(problem);
    }
    // The User pressed Save for these; what an edit she gave up cannot take back stays in the list.
    if (isSaved && problems.length) setError({ code: "invalid_request", message: problems.join(" ") });
  };

  return {
    files: useMemo(() => (out.length ? held.filter(({ id }) => !out.includes(id)) : held), [held, out]),
    adding: adding.filter((item) => item.artifactId === artifactId),
    add,
    isEdited: out.length > 0 || added.length > 0,
    takeOut: (fileId) => changeEdit((now) => ({ out: [...now.out, fileId] })),
    endEdit
  };
}
