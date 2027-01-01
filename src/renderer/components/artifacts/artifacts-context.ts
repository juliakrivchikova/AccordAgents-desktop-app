import { createContext } from "react";
import type { ArtifactSummary } from "../../../shared/types";

/** Where an opened document lands: one of its versions, or the newest draft
 *  a member submitted to it (a card in the chat opens both), or a comment or
 *  a question in its text (`at`, by its id; `version`: the one the comment was
 *  written on). Without one it opens as it is. */
export type ArtifactFocus = { version: number } | { draftAuthor: string } | { at: string; version?: number };

// Shared by the chat timeline (artifact link chips) and the artifacts panel.
// Links resolve the artifact's CURRENT name from byId at render time, so a
// rename updates every existing reference without rewriting messages.
export interface ArtifactsContextValue {
  byId: ReadonlyMap<string, ArtifactSummary>;
  openArtifact: (artifactId: string, focus?: ArtifactFocus) => void;
}

export const ArtifactsContext = createContext<ArtifactsContextValue | undefined>(undefined);

/** How a link opens its paper where it may be of any chat: what is written on
 *  a task (TaskPaperLinks). Elsewhere it opens beside the chat it stands in. */
export const PaperLinkContext = createContext<((artifactId: string) => void) | undefined>(undefined);
