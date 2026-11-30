import { useEffect, useState } from "react";

const NONE: ReadonlySet<string> = new Set();

/** Live background work by chat and member: true while the member runs some. */
export type BackgroundWorkChanges = ReadonlyMap<string, ReadonlyMap<string, boolean>>;

/** The chats with live background work: the members the first read named,
 *  with every change reported since applied on top of them. */
export function chatsWithBackgroundWork(read: Readonly<Record<string, readonly string[]>>, changes: BackgroundWorkChanges): Set<string> {
  const ids = new Set<string>();
  for (const conversationId of new Set([...Object.keys(read), ...changes.keys()])) {
    const members = new Set(read[conversationId] ?? []);
    for (const [participantId, working] of changes.get(conversationId) ?? []) {
      if (working) members.add(participantId);
      else members.delete(participantId);
    }
    if (members.size > 0) ids.add(conversationId);
  }
  return ids;
}

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((id) => right.has(id));
}

/**
 * The chats where a member's background work (Claude Code
 * `run_in_background`) is live, here or on a machine, whichever chat is open:
 * the chat list marks them as working, as it marks a running turn
 * (`sidebarSessionMark`; the User, 2026-11-30: a chat whose tasks ran
 * showed nothing until it was opened).
 * Read once from the main process; the changes it pushes meanwhile are
 * applied on top of that answer, never dropped.
 */
export function useChatsWithBackgroundWork(): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(NONE);
  useEffect(() => {
    let cancelled = false;
    let read: Record<string, string[]> | undefined;
    const changes = new Map<string, Map<string, boolean>>();
    const publish = (): void => {
      if (cancelled || !read) return;
      const next = chatsWithBackgroundWork(read, changes);
      setIds((current) => (sameIds(current, next) ? current : next));
    };
    const unsubscribe = window.consensus.onChatBackgroundTasks?.((event) => {
      const members = changes.get(event.conversationId) ?? new Map<string, boolean>();
      members.set(event.participantId, event.tasks.length > 0);
      changes.set(event.conversationId, members);
      publish();
    });
    void (window.consensus.getBackgroundTaskMembersByChat?.() ?? Promise.resolve({}))
      .catch(() => ({}))
      .then((answer) => {
        read = answer ?? {};
        publish();
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);
  return ids;
}
