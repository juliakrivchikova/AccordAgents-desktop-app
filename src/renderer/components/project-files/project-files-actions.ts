import { createContext } from "react";
import { toast } from "sonner";

import { writeClipboardText } from "../../../shared/clipboard";
import type { LocalFileOpenAction, RepoFileMention } from "../../../shared/types";
import { chatDraftKey, draftKey, isEmptyDraftList, isEmptyDraftText, setStoredDraft } from "../../app/composer-draft-store";
import { composerCaret } from "../../app/composer-focus-request";
import { cleanIpcError } from "../../lib/ipc-error";
import { draftHasFileMention, insertFileMentionAt } from "../chat/chat-composer-draft-utils";
import { type AppText, t } from "../../lib/i18n";

/** What the project tree asks of the app around it: the terminal panel lives with the window, not the chat. */
export interface ProjectFilesAppActions {
  /** A new tab of the terminal panel in a folder of the project ("" its own folder). */
  openTerminal: (repoPath: string, folder: string) => void;
}

export const ProjectFilesAppContext = createContext<ProjectFilesAppActions>({ openTerminal: () => undefined });

/** "Reveal in Finder" for a row, "Open in Finder" for the folder itself. */
export function folderOpenLabel(revealLabel: AppText): string {
  return t(revealLabel === "Reveal in Finder" ? "Open in Finder" : revealLabel === "Show in File Explorer" ? "Open in File Explorer" : "Open in file manager");
}

/** A path of the project as the system writes it, from its real folder. */
export function absoluteProjectPath(root: string, path: string): string {
  if (!path) return root;
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${separator}${path.split("/").join(separator)}`;
}

export async function copyPath(text: string): Promise<void> {
  if (await writeClipboardText(text, (value) => navigator.clipboard.writeText(value)) === "failed") {
    toast.error("Could not copy the path.");
  }
}

export async function openProjectFolder(conversationId: string, path: string, action: LocalFileOpenAction): Promise<void> {
  try {
    await window.consensus.openLocalFolder({ conversationId, path, action });
  } catch (error) {
    toast.error((error instanceof Error && cleanIpcError(error)) || "Could not open the folder.");
  }
}

/**
 * Add to chat: the file goes into the chat's composer as the same mention
 * the @ search makes, where the composer's caret is (at the end of what is
 * typed when the User has not been in it). Nothing is sent. Answers where
 * the caret goes, right after the mention, for when the menu hands the
 * keyboard to the composer; nothing when the file is mentioned already.
 */
export function addFileToChat(conversationId: string, path: string): number | undefined {
  const composer = chatDraftKey(conversationId);
  const at = composerCaret(conversationId);
  let caret: number | undefined;
  setStoredDraft<string>(
    draftKey("text", composer),
    (text) => {
      if (draftHasFileMention(text, path)) return text;
      const inserted = insertFileMentionAt(text, path, at ?? text.length);
      caret = inserted.caret;
      return inserted.value;
    },
    "",
    isEmptyDraftText
  );
  setStoredDraft<RepoFileMention[]>(
    draftKey("files", composer),
    (files) => (files.some((file) => file.path === path) ? files : [...files, { path }]),
    [],
    isEmptyDraftList
  );
  return caret;
}
