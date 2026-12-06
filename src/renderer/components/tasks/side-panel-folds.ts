import { useCallback, useState } from "react";

// The side panel's sections a chat keeps opened or folded, on this device,
// remembered per chat: its Agents opened under its tasks (the User's
// concept, 2026-12-01: folded by default when the chat has tasks), and its
// Tasks folded (the User, 2026-12-03: "fold it like every other section";
// open by default).
const AGENTS_OPEN_KEY = "accordagents.tasks.agentsOpen.v1";
const TASKS_FOLDED_KEY = "accordagents.tasks.tasksFolded.v1";
const ARTIFACTS_FOLDED_KEY = "accordagents.sidePanel.artifactsFolded.v1";
const ARTIFACTS_ARCHIVED_OPEN_KEY = "accordagents.sidePanel.artifactsArchivedOpen.v1";
const FILES_FOLDED_KEY = "accordagents.sidePanel.filesFolded.v1";
/** Chats kept; the oldest go first. */
const KEPT_MAX = 200;

function read(key: string): string[] {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(key) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function write(key: string, chats: readonly string[]): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(chats.slice(-KEPT_MAX)));
  } catch {
    // A full or blocked storage only forgets the choice after a restart.
  }
}

/** Whether this chat is in the kept list, and its toggle. */
function useChatList(key: string, conversationId: string): { listed: boolean; toggle: () => void } {
  const [listed, setListed] = useState(() => read(key).includes(conversationId));
  const toggle = useCallback(() => {
    const next = !listed;
    const others = read(key).filter((id) => id !== conversationId);
    write(key, next ? [...others, conversationId] : others);
    setListed(next);
  }, [key, conversationId, listed]);
  return { listed, toggle };
}

/** Whether this chat's Agents are open under its tasks, and its toggle. */
export function useAgentsFold(conversationId: string): { open: boolean; toggle: () => void } {
  const { listed, toggle } = useChatList(AGENTS_OPEN_KEY, conversationId);
  return { open: listed, toggle };
}

/** Whether this chat's Tasks are open (unless she folded them), and its toggle. */
export function useTasksFold(conversationId: string): { open: boolean; toggle: () => void } {
  const { listed, toggle } = useChatList(TASKS_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

/** Whether this chat's Artifacts section is open in the side panel, and its toggle. */
export function useArtifactsFold(conversationId: string): { open: boolean; toggle: () => void } {
  const { listed, toggle } = useChatList(ARTIFACTS_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

/** Whether archived artifacts are expanded in the side panel (collapsed by default). */
export function useArtifactsArchivedFold(conversationId: string): { open: boolean; toggle: () => void } {
  const { listed, toggle } = useChatList(ARTIFACTS_ARCHIVED_OPEN_KEY, conversationId);
  return { open: listed, toggle };
}

/** Whether this chat's Files section is open in the side panel, and its toggle. */
export function useFilesFold(conversationId: string): { open: boolean; toggle: () => void } {
  const { listed, toggle } = useChatList(FILES_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}
