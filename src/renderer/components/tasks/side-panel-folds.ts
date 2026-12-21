import { useCallback, useState } from "react";

// The side panel's sections a chat keeps opened or folded on this device,
// remembered per chat: its Agents opened under its tasks (the User's concept,
// 2026-12-01: folded by default when the chat has tasks), its Tasks folded
// (the User, 2026-12-03: "fold it like every other section"; open by default),
// and the remaining unified sections. Background updates never overwrite these.
const AGENTS_OPEN_KEY = "accordagents.tasks.agentsOpen.v1";
const AGENTS_FOLDED_KEY = "accordagents.sidePanel.agentsFolded.v1";
const TASKS_FOLDED_KEY = "accordagents.tasks.tasksFolded.v1";
const CHANGES_FOLDED_KEY = "accordagents.sidePanel.changesFolded.v1";
const PR_FOLDED_KEY = "accordagents.sidePanel.pullRequestsFolded.v1";
const BACKGROUND_FOLDED_KEY = "accordagents.sidePanel.backgroundFolded.v1";
const ARTIFACTS_FOLDED_KEY = "accordagents.sidePanel.artifactsFolded.v1";
const ARTIFACTS_ARCHIVED_OPEN_KEY = "accordagents.sidePanel.artifactsArchivedOpen.v1";
const ATTACHMENTS_OPEN_KEY = "accordagents.sidePanel.attachmentsOpen.v1";
const MCP_OPEN_KEY = "accordagents.sidePanel.mcpOpen.v1";
const HISTORY_OPEN_KEY = "accordagents.sidePanel.historyOpen.v1";
/** Chats kept; the oldest go first. */
const KEPT_MAX = 200;

export interface SidePanelFoldState {
  open: boolean;
  toggle: () => void;
}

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

function setMembership(key: string, conversationId: string, included: boolean): void {
  const others = read(key).filter((id) => id !== conversationId);
  write(key, included ? [...others, conversationId] : others);
}

function readExplicitAgentsFold(conversationId: string): boolean | undefined {
  if (read(AGENTS_OPEN_KEY).includes(conversationId)) return true;
  if (read(AGENTS_FOLDED_KEY).includes(conversationId)) return false;
  return undefined;
}

/** Agents fold: single per-chat explicit preference so toggling Agents stays
 *  sticky even when tasks arrive; falls back to `!hasTasks` only when unset. */
export function useAgentsFold(conversationId: string, hasTasks = true): SidePanelFoldState {
  const [explicit, setExplicit] = useState<boolean | undefined>(() => readExplicitAgentsFold(conversationId));
  const open = explicit ?? !hasTasks;
  const toggle = useCallback(() => {
    const next = !(explicit ?? !hasTasks);
    setMembership(AGENTS_OPEN_KEY, conversationId, next);
    setMembership(AGENTS_FOLDED_KEY, conversationId, !next);
    setExplicit(next);
  }, [conversationId, explicit, hasTasks]);
  return { open, toggle };
}

export function useTasksFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(TASKS_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

export function useChangesFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(CHANGES_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

export function usePullRequestsFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(PR_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

export function useBackgroundFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(BACKGROUND_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

export function useArtifactsFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(ARTIFACTS_FOLDED_KEY, conversationId);
  return { open: !listed, toggle };
}

export function useArtifactsArchivedFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(ARTIFACTS_ARCHIVED_OPEN_KEY, conversationId);
  return { open: listed, toggle };
}

/** Attachments section (collapsed by default to keep vertical density compact). */
export function useFilesFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(ATTACHMENTS_OPEN_KEY, conversationId);
  return { open: listed, toggle };
}

/** MCP servers section (collapsed by default). */
export function useMcpFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(MCP_OPEN_KEY, conversationId);
  return { open: listed, toggle };
}

/** Earlier and removed agent sessions folded inside Agents. */
export function useHistoryFold(conversationId: string): SidePanelFoldState {
  const { listed, toggle } = useChatList(HISTORY_OPEN_KEY, conversationId);
  return { open: listed, toggle };
}
