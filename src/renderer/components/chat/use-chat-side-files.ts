import { useEffect, useMemo, useRef, useState } from "react";

import { orderChatListedAttachments } from "../../../shared/chatAttachments";
import type { ChatListedAttachment, ChatMessage } from "../../../shared/types";
import { chatMessageFileAttachments, chatMessageImageAttachments } from "./chat-message-metadata";

export type ChatSideFileItem = ChatListedAttachment;

export const collectChatSideFiles = (messages: readonly ChatMessage[]): ChatSideFileItem[] => {
  const groups: Array<{ files: ReturnType<typeof chatMessageFileAttachments>; images: ReturnType<typeof chatMessageImageAttachments> }> = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    groups.push({
      files: chatMessageFileAttachments(message),
      images: chatMessageImageAttachments(message)
    });
  }
  return orderChatListedAttachments(groups);
};

const mergeChatSideFiles = (
  primary: readonly ChatSideFileItem[],
  secondary: readonly ChatSideFileItem[]
): ChatSideFileItem[] => {
  const seen = new Set<string>();
  const merged: ChatSideFileItem[] = [];
  for (const item of primary) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  for (const item of secondary) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
};

export interface ChatSideFilesState {
  items: readonly ChatSideFileItem[];
  listError: boolean;
}

/** Whole-chat attachment inventory kept on the mounted conversation so
 *  drilling into previews and returning never flashes partial counts. */
export const useChatSideFiles = (
  conversationId: string,
  messages: readonly ChatMessage[],
  enabled: boolean
): ChatSideFilesState => {
  const loadedItems = useMemo(() => collectChatSideFiles(messages), [messages]);
  const loadedSignature = useMemo(() => loadedItems.map((item) => item.id).join("\0"), [loadedItems]);
  const [fetched, setFetched] = useState<{
    conversationId: string;
    signature: string;
    items: ChatSideFileItem[];
    error: boolean;
  } | undefined>();
  const [remoteRevision, setRemoteRevision] = useState(0);
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const knownIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!enabled) return undefined;
    const listFn = window.consensus?.listChatAttachments;
    if (typeof listFn !== "function") {
      setFetched(undefined);
      return undefined;
    }
    let cancelled = false;
    void listFn({ conversationId })
      .then((result) => {
        if (cancelled || conversationIdRef.current !== conversationId) return;
        const next = Array.isArray(result?.attachments) ? result.attachments : [];
        setFetched({ conversationId, signature: loadedSignature, items: next, error: false });
      })
      .catch(() => {
        if (cancelled || conversationIdRef.current !== conversationId) return;
        setFetched((current) => ({
          conversationId,
          signature: loadedSignature,
          items: current?.conversationId === conversationId ? current.items : [],
          error: true
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, enabled, loadedSignature, remoteRevision]);

  // Catch attachments added to or removed from older off-page messages before
  // page trimming, without re-querying SQLite on text-only streaming updates.
  useEffect(() => {
    if (!enabled || typeof window.consensus?.onConversationUpdated !== "function") {
      return undefined;
    }
    return window.consensus.onConversationUpdated((update) => {
      if (update.id !== conversationIdRef.current) {
        return;
      }
      if (Array.isArray(update.messageDelta?.removedIds) && update.messageDelta.removedIds.length > 0) {
        setRemoteRevision((value) => value + 1);
        return;
      }
      if (!Array.isArray(update.messages)) {
        return;
      }
      const known = knownIdsRef.current;
      for (const message of update.messages) {
        for (const file of chatMessageFileAttachments(message)) {
          if (!known.has(file.id)) {
            setRemoteRevision((value) => value + 1);
            return;
          }
        }
        for (const image of chatMessageImageAttachments(message)) {
          if (!known.has(image.id)) {
            setRemoteRevision((value) => value + 1);
            return;
          }
        }
      }
    });
  }, [enabled]);

  const items = useMemo(() => {
    if (fetched?.conversationId !== conversationId) return loadedItems;
    if (fetched.signature === loadedSignature && !fetched.error) return fetched.items;
    return mergeChatSideFiles(loadedItems, fetched.items);
  }, [conversationId, fetched, loadedItems, loadedSignature]);

  knownIdsRef.current = useMemo(() => new Set(items.map((item) => item.id)), [items]);

  return {
    items,
    listError: fetched?.conversationId === conversationId ? fetched.error : false
  };
};
