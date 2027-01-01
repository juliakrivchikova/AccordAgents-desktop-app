import { useCallback, useMemo, useRef, useState } from "react";

import { decisionKey, isDecisionComment, presentRecipient, waitingCommentsOf } from "../../../shared/chatComments";
import type { ArtifactSummary, ChatComment, ChatCommentsRequest, ChatParticipant, Conversation, DecisionComment, SentComment } from "../../../shared/types";
import { sessionsViewLabel, type SessionsViewNames } from "../../../shared/sessionsViewText";
import { t, useLocale } from "../../lib/i18n";
import { doing, forgetPaperSteps, recordComments } from "../artifacts/paper-steps";
import { imageInputsOf } from "../chat/use-chat-composer-images";
import type { ChatCommentsView } from "./chat-comments-context";
import { answerId, usePaperAnswers } from "./use-paper-answers";
import { draftPictures } from "./use-comment-drafts";

const NONE: readonly SentComment[] = [];
const NOTHING_SENT: readonly string[] = [];

/** The pictures a comment has now in its box. */
const picturesOf = (conversationId: string, { id }: ChatComment) => ({ images: imageInputsOf(draftPictures(conversationId, id)) });

/** The chat's comments: as its last update has them, or as the answer to a
 *  change made here has them until the next update comes; and her answers that
 *  wait in its papers. */
export function useChatComments(props: {
  conversation: Conversation;
  participants: readonly ChatParticipant[];
  /** How the sessions view names members; none, the classic view. */
  names: SessionsViewNames | undefined;
  /** The chat's papers, which keep her answers themselves. */
  papers: readonly ArtifactSummary[];
  onWarnings?: (warnings: string[]) => void;
}): ChatCommentsView {
  const { conversation, participants, names, papers, onWarnings } = props;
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

  const answers = usePaperAnswers(conversationId, papers, members);
  const comments = current?.waiting ?? waitingCommentsOf({ waitingComments });
  const waiting = useMemo(() => (answers.waiting.length ? [...comments, ...answers.waiting] : comments), [comments, answers.waiting]);
  const sent = current?.sent ?? sentComments ?? NONE;

  const waitingNow = useRef({ waiting, comments });
  waitingNow.current = { waiting, comments };
  /** What she picks goes to her server first: a send that overtakes it would take what the paper had before. */
  const picking = useRef(new Map<Promise<void>, DecisionComment>());
  const change = useCallback((request: ChatCommentsRequest, takesBack = false) => doing((async () => {
    // Its answer names these alone: what papers keep is not gone when it is not among them.
    const { current: { comments: before } } = waitingNow;
    const { waiting: left, sent: out, warnings } = await window.consensus.chatComments(request);
    if (left && out) {
      setAhead({ of: shown.current, waiting: left, sent: out });
      if (!takesBack) recordComments(request, before, { waiting: left, sent: out });
    }
    if (warnings?.length) onWarnings?.(warnings);
  })()), [onWarnings]);

  return useMemo((): ChatCommentsView => {
    /** `text`: none takes the answer back. */
    const answer = (comment: DecisionComment, text: string | undefined, takesBack = false): Promise<void> => {
      const pick = doing((async () => {
        const { current: { waiting: before } } = waitingNow;
        const after = await answers.answer(comment.place, text);
        if (!takesBack) recordComments({ conversationId, action: "save", comment: { ...comment, id: answerId(comment.place) } }, before, { waiting: after, sent: NONE });
        // One that waits with the chat since before papers kept them gives way to it.
        const old = comments.find((other) => isDecisionComment(other) && decisionKey(other.place) === decisionKey(comment.place));
        if (old) await change({ conversationId, action: "remove", id: old.id }, true);
      })());
      picking.current.set(pick, comment);
      const done = (): void => void picking.current.delete(pick);
      pick.then(done, done);
      return pick;
    };
    return {
      conversationId,
      members,
      recipient: (to) => presentRecipient(members, to),
      waiting,
      sent,
      keepsAnswers: answers.keeps,
      signs: answers.signs(comments),
      save: (comment, takesBack) => (isDecisionComment(comment) && answers.keeps(comment.place.artifactId)
        ? answer(comment, comment.text, takesBack) : change({ conversationId, action: "save", comment, ...(takesBack ? {} : picturesOf(conversationId, comment)) }, takesBack)),
      remove: (id, takesBack) => {
        const waits = [...answers.waiting, ...picking.current.values()].find(({ place }) => answerId(place) === id);
        return waits ? answer(waits, undefined, takesBack) : change({ conversationId, action: "remove", id }, takesBack);
      },
      sending,
      send: async ({ comment, paper, papers: published } = {}) => {
        const ids = comment ? [comment.id] : waiting.flatMap(({ id, place }) => (!paper || ("artifactId" in place && place.artifactId === paper) ? [id] : []));
        setSending((others) => [...others, ...ids]);
        try {
          // One that failed is told on its card and here: nothing goes without it.
          if (!comment) await Promise.all(picking.current.keys());
          await change({
            conversationId, action: "send", runId: crypto.randomUUID(),
            ...(comment ? { comment, ...picturesOf(conversationId, comment) } : {}), ...(paper ? { onlyPaper: paper } : {}), ...(published?.length ? { papers: published } : {})
          });
        } finally {
          setSending((all) => all.filter((id) => !ids.includes(id)));
        }
        if (comment) return;
        answers.waiting.forEach(({ place: { artifactId } }) => { if (!paper || paper === artifactId) forgetPaperSteps(artifactId); });
        answers.sent();
      }
    };
  }, [conversationId, members, waiting, comments, sent, sending, answers, change]);
}
