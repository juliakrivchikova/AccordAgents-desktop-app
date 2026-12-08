import { useEffect, useRef } from "react";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import type { ChatViewModel } from "./use-chat-view-model";

/** A restored thread (or Back to thread from a file) whose root is not in the
 *  loaded messages: its page is loaded once, and the thread is dropped when it is gone. */
export function useRestoredThreadRoot(props: ChatConversationViewProps, model: ChatViewModel): void {
  const { selectedThreadRootId, selectedThreadRoot, setSelectedThreadRootId } = model;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const selectedThreadRootIdRef = useRef(selectedThreadRootId);
  selectedThreadRootIdRef.current = selectedThreadRootId;
  const loadMessagePageForMessageRef = useRef(props.onLoadMessagePageForMessage);
  loadMessagePageForMessageRef.current = props.onLoadMessagePageForMessage;
  const missingThreadCheckedRef = useRef<string | undefined>();
  useEffect(() => {
    if (!selectedThreadRootId) {
      missingThreadCheckedRef.current = undefined;
      return;
    }
    if (selectedThreadRoot) {
      missingThreadCheckedRef.current = undefined;
      return;
    }
    if (!props.hasOlderMessages) {
      setSelectedThreadRootId(undefined);
      return;
    }
    if (missingThreadCheckedRef.current === selectedThreadRootId || props.olderMessagesLoading) {
      return;
    }
    // Restored thread (or Back to thread from a file) whose root lives on an
    // older page: load its page once before concluding it is gone.
    const targetId = selectedThreadRootId;
    missingThreadCheckedRef.current = targetId;
    void loadMessagePageForMessageRef.current(targetId, {
      onNotFound: () => {
        if (mountedRef.current && selectedThreadRootIdRef.current === targetId) {
          setSelectedThreadRootId(undefined);
        }
      }
    }).catch(() => undefined);
  }, [selectedThreadRootId, selectedThreadRoot, props.hasOlderMessages, props.olderMessagesLoading, setSelectedThreadRootId]);
}
