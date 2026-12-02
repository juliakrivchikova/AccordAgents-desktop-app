import { useCallback, useState } from "react";

// Chats whose side panel shows its Agents opened under their tasks (the
// User's concept, 2026-12-01: folded by default when the chat has tasks,
// opened with a click and remembered per chat), on this device.
const STORAGE_KEY = "accordagents.tasks.agentsOpen.v1";
/** Chats kept; the oldest go first. */
const KEPT_MAX = 200;

function read(): string[] {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function write(chats: readonly string[]): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(chats.slice(-KEPT_MAX)));
  } catch {
    // A full or blocked storage only forgets the choice after a restart.
  }
}

/** Whether this chat's Agents are open under its tasks, and its toggle. */
export function useAgentsFold(conversationId: string): { open: boolean; toggle: () => void } {
  const [open, setOpen] = useState(() => read().includes(conversationId));
  const toggle = useCallback(() => {
    const next = !open;
    const others = read().filter((id) => id !== conversationId);
    write(next ? [...others, conversationId] : others);
    setOpen(next);
  }, [conversationId, open]);
  return { open, toggle };
}
