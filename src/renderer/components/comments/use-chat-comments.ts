import { useCallback, useMemo, useRef, useState } from "react";

import { presentRecipient, waitingCommentsOf } from "../../../shared/chatComments";
import type { ChatComment, ChatCommentsRequest, ChatParticipant, Conversation, SentComment } from "../../../shared/types";
import { sessionsViewLabel, type SessionsViewNames } from "../../../shared/sessionsViewText";
import { t, useLocale } from "../../lib/i18n";
import { doing, recordComments } from "../artifacts/paper-steps";
import { imageInputsOf } from "../chat/use-chat-composer-images";
import type { ChatCommentsView } from "./chat-comments-context";
import { draftPictures } from "./use-comment-drafts";

const NONE: readonly SentComment[] = [];
const NOTHING_SENT: readonly string[] = [];

/** The pictures a comment has now in its box. */
const picturesOf = (conversationId: string, { id }: ChatComment) => ({ images: imageInputsOf(draftPictures(conversationId, id)) });

/** The chat's comments: as its last update has them, or as the answer to a
 *  change made here has them until the next update comes. */
export function useChatComments(props: {
  conversation: Conversation;
  participants: readonly ChatParticipant[];
  /** How the sessions view names members; none, the classic view. */
  names: SessionsViewNames | undefined;
  onWarnings?: (warnings: string[]) => void;
}): ChatCommentsView {
  const { conversation, participants, names, onWarnings } = props;
  const locale = useLocale();
  const conversationId = conversation.id;
  const { waitingComments, sentComments } = conversation.metadata;
  const shown = useRef(conversation.metadata);
  shown.current = conversation.metadata;
  const [ahead, setAhead] = useState<{ of: Conversation["metadata"]; waiting: readonly ChatComment[]; sent: readonly SentComment[] }>();
  const current = ahead?.of === conversation.metadata ? ahead : undefined;

  const [sending, setSending] = useState(NOTHING_SENT);

  const members = useMemo(() => participants.map((participant) => ({
    id: participant.id,
    handle: participant.handle,
    name: names ? sessionsViewLabel(participant.handle, names) || t("Main session") : `@${participant.handle}`,
    roleConfigId: participant.roleConfigId,
    provider: participant
  })), [participants, names, locale]);

  const waitingNow = useRef<readonly ChatComment[]>(NONE);
  waitingNow.current = current?.waiting ?? waitingCommentsOf({ waitingComments });
  const change = useCallback((request: ChatCommentsRequest, takesBack = false) => doing((async () => {
    const { current: before } = waitingNow;
    const { waiting, sent, warnings } = await window.consensus.chatComments(request);
    if (waiting && sent) {
      setAhead({ of: shown.current, waiting, sent });
      if (!takesBack) recordComments(request, before, { waiting, sent });
    }
    if (warnings?.length) onWarnings?.(warnings);
  })()), [onWarnings]);

  const send = useCallback(async (comment?: ChatComment): Promise<void> => {
    const ids = comment ? [comment.id] : waitingNow.current.map(({ id }) => id);
    setSending((others) => [...others, ...ids]);
    try {
      await change({ conversationId, action: "send", runId: crypto.randomUUID(), ...(comment ? { comment, ...picturesOf(conversationId, comment) } : {}) });
    } finally {
      setSending((all) => all.filter((id) => !ids.includes(id)));
    }
  }, [conversationId, change]);

  return useMemo(() => ({
    conversationId,
    members,
    sending,
    send,
    recipient: (to) => presentRecipient(members, to),
    waiting: current?.waiting ?? waitingCommentsOf({ waitingComments }),
    sent: current?.sent ?? sentComments ?? NONE,
    save: (comment, takesBack) => change({ conversationId, action: "save", comment, ...(takesBack ? {} : picturesOf(conversationId, comment)) }, takesBack),
    remove: (id, takesBack) => change({ conversationId, action: "remove", id }, takesBack)
  }), [conversationId, members, current, waitingComments, sentComments, sending, send, change]);
}
