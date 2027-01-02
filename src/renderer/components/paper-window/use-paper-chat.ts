import { useEffect, useMemo, useState } from "react";

import { chatViewFor, mainSessionParticipantId } from "../../../shared/mainSession";
import { sessionsViewNames } from "../../../shared/sessionsViewText";
import type { ArtifactSummary, PaperChat } from "../../../shared/types";
import type { ChatSessionsLinks } from "../chat/chat-sessions-links";
import { openTaskChat } from "../tasks/open-task-chat";

/** The chat a paper is of, as far as its window needs it, kept current. */
export function usePaperChat(conversationId: string): PaperChat | undefined {
  const [chat, setChat] = useState<PaperChat>();
  useEffect(() => {
    let isLive = true;
    let isTold = false;
    const stop = window.consensus.onPaperChat((next) => {
      if (next.id !== conversationId) return;
      isTold = true;
      setChat(next);
    });
    void window.consensus.getPaperChat(conversationId).then((now) => { if (isLive && !isTold && now) setChat(now); });
    return () => {
      isLive = false;
      stop();
    };
  }, [conversationId]);
  return chat;
}

/** The papers of a chat, kept current. */
export function useChatPapers(conversationId: string): readonly ArtifactSummary[] | undefined {
  const [papers, setPapers] = useState<readonly ArtifactSummary[]>();
  useEffect(() => {
    let last = 0;
    const read = (): void => {
      const number = ++last;
      void window.consensus.listArtifacts({ conversationId }).then((result) => { if (result.ok && number === last) setPapers(result.value); }, () => undefined);
    };
    read();
    const stop = window.consensus.onArtifactsUpdated((event) => { if (event.conversationId === conversationId) read(); });
    return () => {
      last = Infinity;
      stop();
    };
  }, [conversationId]);
  return papers;
}

/** How the chat names its members where it is shown by sessions: their links lead to them in the app's window. */
export function usePaperChatNames(chat: PaperChat | undefined) {
  return useMemo(() => {
    const mainId = chat && chatViewFor(chat.metadata) === "sessions" ? mainSessionParticipantId(chat.metadata) : undefined;
    if (!chat || !mainId) return undefined;
    const members = chat.metadata.participants ?? [];
    const others = members.filter(({ id }) => id !== mainId);
    const mainHandle = members.find(({ id }) => id === mainId)?.handle;
    const links: ChatSessionsLinks = {
      mainSessionId: mainId, mainHandle,
      byHandle: new Map(others.map(({ id, handle, kind, taskTitle }) => [handle.toLowerCase(), { id, kind, title: taskTitle || handle }])),
      openMember: (participantId) => void openTaskChat({ conversationId: chat.id, participantId })
    };
    return { links, names: sessionsViewNames(mainHandle, others.map(({ handle, taskTitle }) => [handle, taskTitle || handle] as const)) };
  }, [chat]);
}
