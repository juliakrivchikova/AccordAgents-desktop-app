import { useEffect, useMemo, useRef, useState } from "react";

import type { ChatMessage, ConversationUpdate } from "../../../shared/types";

export function latestLoadedFileChangesMessage(messages: readonly ChatMessage[]): ChatMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (candidate?.metadata?.fileChanges?.files?.length) {
      return candidate;
    }
  }
  return undefined;
}

function newerChangeMessage(loaded: ChatMessage | undefined, fetched: ChatMessage | undefined): ChatMessage | undefined {
  if (!loaded) return fetched;
  if (!fetched) return loaded;
  if (loaded.id === fetched.id) return loaded;
  const loadedMs = Date.parse(loaded.createdAt);
  const fetchedMs = Date.parse(fetched.createdAt);
  if (Number.isFinite(loadedMs) && Number.isFinite(fetchedMs)) {
    return fetchedMs > loadedMs ? fetched : loaded;
  }
  return fetched.createdAt > loaded.createdAt ? fetched : loaded;
}

/** Resolves the latest reply with recorded file changes across the whole chat
 *  so the side panel's Changes row stays accurate even when the reply is off-page
 *  or a search jump left an unloaded gap between loaded message pages. */
export function useSideLatestChanges(
  conversationId: string,
  messages: readonly ChatMessage[],
  enabled: boolean
): ChatMessage | undefined {
  const loaded = useMemo(() => latestLoadedFileChangesMessage(messages), [messages]);
  const [fetched, setFetched] = useState<ChatMessage | undefined>();
  const [revision, setRevision] = useState(0);
  const invalidatedByRemovalRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const finder = window.consensus?.findLatestFileChangesMessage;
    if (typeof finder !== "function") {
      setFetched(undefined);
      return undefined;
    }
    let cancelled = false;
    const afterRemoval = invalidatedByRemovalRef.current;
    void finder(conversationId)
      .then((message) => {
        if (cancelled) return;
        invalidatedByRemovalRef.current = false;
        setFetched(message?.metadata?.fileChanges?.files?.length ? message : undefined);
      })
      .catch(() => {
        if (cancelled) return;
        if (afterRemoval) {
          invalidatedByRemovalRef.current = false;
          setFetched(undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, enabled, revision]);

  useEffect(() => {
    if (!enabled || typeof window.consensus?.onConversationUpdated !== "function") {
      return undefined;
    }
    return window.consensus.onConversationUpdated((update: ConversationUpdate) => {
      if (update.id !== conversationId) return;
      const removed = Array.isArray(update.messageDelta?.removedIds) && update.messageDelta.removedIds.length > 0;
      const addedFileChanges = Array.isArray(update.messages)
        && update.messages.some((message) => Boolean(message.metadata?.fileChanges?.files?.length));
      if (removed) {
        invalidatedByRemovalRef.current = true;
      }
      if (removed || addedFileChanges) {
        setRevision((value) => value + 1);
      }
    });
  }, [conversationId, enabled]);

  return newerChangeMessage(loaded, fetched);
}

export function formatReplyAuthor(
  message: Pick<ChatMessage, "participantId" | "participantLabel">,
  participants: readonly { id: string; handle: string }[],
  viewLabel: (label: string) => string
): string {
  const handle = participants.find((participant) => participant.id === message.participantId)?.handle;
  return viewLabel(handle ? `@${handle}` : message.participantLabel ?? "").replace(/^@/, "");
}

/** Retains and resolves off-page change replies by exact message ID so an open
 *  review survives newer replies arriving AND a restored cloud `changesOf` file
 *  never falls through to the local file reader before its originating reply is confirmed. */
export function useResolvedChangesMessages(
  conversationId: string,
  messages: readonly ChatMessage[],
  resolvedChangesMessage: ChatMessage | undefined,
  activeChangesId: string | undefined
): { messages: readonly ChatMessage[]; resolving: boolean } {
  const retainedRef = useRef<Map<string, ChatMessage>>(new Map());
  const [lookedUp, setLookedUp] = useState<{ conversationId: string; id: string; message?: ChatMessage; done: boolean } | undefined>();
  const retentionKey = (id: string): string => `${conversationId}\0${id}`;

  if (resolvedChangesMessage) {
    retainedRef.current.set(retentionKey(resolvedChangesMessage.id), resolvedChangesMessage);
  }

  const inLoaded = Boolean(activeChangesId && messages.some((message) => message.id === activeChangesId));
  const inRetained = activeChangesId ? retainedRef.current.get(retentionKey(activeChangesId)) : undefined;
  const needsExactLookup = Boolean(activeChangesId && !inLoaded && !inRetained);

  useEffect(() => {
    if (!needsExactLookup || !activeChangesId) {
      return undefined;
    }
    const listMessages = window.consensus?.listConversationMessages;
    if (typeof listMessages !== "function") {
      setLookedUp({ conversationId, id: activeChangesId, done: true });
      return undefined;
    }
    let cancelled = false;
    setLookedUp({ conversationId, id: activeChangesId, done: false });
    void listMessages({ conversationId, aroundMessageId: activeChangesId, limit: 1 })
      .then((page) => {
        if (cancelled) return;
        const found = page.messages.find((message) => message.id === activeChangesId);
        if (found) {
          retainedRef.current.set(`${conversationId}\0${found.id}`, found);
        }
        setLookedUp({ conversationId, id: activeChangesId, message: found, done: true });
      })
      .catch(() => {
        if (cancelled) return;
        setLookedUp({ conversationId, id: activeChangesId, done: true });
      });
    return () => {
      cancelled = true;
    };
  }, [activeChangesId, conversationId, needsExactLookup]);

  const lookedUpMatch = lookedUp?.conversationId === conversationId && lookedUp.id === activeChangesId ? lookedUp : undefined;
  const fallback = inRetained ?? lookedUpMatch?.message;
  const resolving = needsExactLookup && !lookedUpMatch?.done;
  const merged = fallback && !inLoaded ? [...messages, fallback] : messages;
  return { messages: merged, resolving };
}
