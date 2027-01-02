import { useCallback, useMemo, useRef, useState } from "react";

import { batchKey, decisionKey, isDecisionComment, presentRecipient, waitingCommentsOf } from "../../../shared/chatComments";
import type { ArtifactSummary, ChatComment, ChatCommentsRequest, ChatParticipant, Conversation, DecisionComment, DecisionPlace, SentComment } from "../../../shared/types";
import { sessionsViewLabel, type SessionsViewNames } from "../../../shared/sessionsViewText";
import { t, useLocale } from "../../lib/i18n";
import { doing, endPaperSteps, recordComments } from "../artifacts/paper-steps";
import { endSpeaking } from "../chat/speaking-field";
import { NOT_RECOGNIZED } from "../chat/use-dictation";
import { imageInputsOf } from "../chat/use-chat-composer-images";
import type { ChatCommentsView } from "./chat-comments-context";
import { answerId, usePaperAnswers } from "./use-paper-answers";
import { draftPictures, keepEdits } from "./use-comment-drafts";

const NONE: readonly SentComment[] = [];
const NOTHING_SENT: readonly string[] = [];
const NOTHING_PICKED: ReadonlyMap<string, DecisionComment | undefined> = new Map();

/** The pictures a comment has now in its box. */
const picturesOf = (conversationId: string, { id }: ChatComment) => ({ images: imageInputsOf(draftPictures(conversationId, id)) });

/** What is known of the chat they are in: all of it, or what the window of a paper has. */
interface CommentedChat {
  id: string;
  metadata: Pick<Conversation["metadata"], "waitingComments" | "sentComments">;
}

/** The chat's comments: as its last update has them, or as the answer to a
 *  change made here has them until the next update comes; and her answers that
 *  wait in its papers. */
export function useChatComments(props: {
  conversation: CommentedChat;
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
  const [ahead, setAhead] = useState<{ of: CommentedChat["metadata"]; waiting: readonly ChatComment[]; sent: readonly SentComment[] }>();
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
  const sent = current?.sent ?? sentComments ?? NONE;
  /** What she puts into a paper, or (none) takes out of it, shows at once, everywhere in the same moment: by its id, until her server has it. */
  const [picked, setPicked] = useState(NOTHING_PICKED);
  const { waiting, read } = useMemo(() => {
    // What a message of hers carries is sent, as the chat shows, though its paper does not say so yet: her server cannot be reached, or it has the message and the paper is read again.
    const isCarried = ({ place, text, createdAt }: DecisionComment): boolean => sent.some((comment) =>
      isDecisionComment(comment) && decisionKey(comment.place) === decisionKey(place) && comment.text === text && (comment.pickedAt ?? comment.createdAt) >= createdAt);
    const kept = new Map<string, DecisionComment | undefined>([...answers.waiting.map((answer) => [answer.id, answer] as const), ...picked]);
    const left = [...kept.values()].flatMap((answer) => (answer && !isCarried(answer) ? answer : []));
    // A question whose first answer she takes out asks again.
    const asksAgain = answers.waiting.filter(({ id, place }) => !kept.get(id) && place.before === undefined).map(({ place }) => place);
    const asks = new Map([...answers.read].map(([id, open]) => [id, open && [...open, ...asksAgain.flatMap(({ artifactId, decisionId }) => (artifactId === id ? decisionId : []))]]));
    return { waiting: left.length ? [...comments, ...left] : comments, read: asks };
  }, [comments, answers.waiting, answers.read, picked, sent]);

  const waitingNow = useRef({ waiting, comments });
  waitingNow.current = { waiting, comments };
  /** What she picks goes to her server first: a send that overtakes it would take what the paper had before. */
  const picking = useRef(new Map<Promise<void>, DecisionComment>());
  const change = useCallback((request: ChatCommentsRequest, takesBack = false): Promise<{ declined?: true }> => doing((async () => {
    // Its answer names these alone: what papers keep is not gone when it is not among them.
    const { current: { comments: before } } = waitingNow;
    const { waiting: left, sent: out, warnings, declined } = await window.consensus.chatComments(request);
    if (left && out) {
      setAhead({ of: shown.current, waiting: left, sent: out });
      if (!takesBack) recordComments(request, before, { waiting: left, sent: out });
    }
    if (warnings?.length) onWarnings?.(warnings);
    return { declined };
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
      const id = answerId(comment.place);
      setPicked((others) => new Map(others).set(id, text === undefined ? undefined : { ...comment, id }));
      const done = (): void => {
        picking.current.delete(pick);
        // She may have changed it again meanwhile.
        const isLast = ![...picking.current.values()].some(({ place }) => answerId(place) === id);
        if (isLast) setPicked((others) => new Map([...others].filter(([other]) => other !== id)));
      };
      pick.then(done, done);
      return pick;
    };
    const save = async (comment: ChatComment, takesBack?: boolean): Promise<void> => {
      if (isDecisionComment(comment) && answers.keeps(comment.place.artifactId)) return answer(comment, comment.text, takesBack);
      await change({ conversationId, action: "save", comment, ...(takesBack ? {} : picturesOf(conversationId, comment)) }, takesBack);
    };
    return {
      conversationId,
      members,
      recipient: (to) => presentRecipient(members, to),
      waiting,
      sent,
      read,
      hasUnsent: (artifactId) => [...comments, ...answers.waiting, ...picking.current.values()].some(({ place }) => batchKey(place) === artifactId),
      keepsAnswers: answers.keeps,
      signs: (artifactId) => answers.signs(artifactId, comments.filter(({ place }) => batchKey(place) === artifactId)),
      save,
      remove: async (id, takesBack) => {
        const waits = [...answers.waiting, ...picking.current.values()].find(({ place }) => answerId(place) === id);
        await (waits ? answer(waits, undefined, takesBack) : change({ conversationId, action: "remove", id }, takesBack));
      },
      sending,
      send: async ({ comment, batch, papers: published }) => {
        const going = comment ? [comment] : waiting.filter(({ place }) => batchKey(place) === batch);
        const ids = [...going.map(({ id }) => id), ...(comment ? [] : [batch])];
        /** What she picked for it a moment ago goes to the paper before it. */
        const isOfIt = (place: DecisionPlace): boolean => (!comment ? place.artifactId === batch : isDecisionComment(comment) && decisionKey(place) === decisionKey(comment.place));
        // One that is on its way may be there before its dictation ends.
        const isAnswered = [...answers.waiting, ...picking.current.values()].some(({ place }) => place.artifactId === batch);
        let picks: Promise<void>[] = [];
        setSending((others) => [...others, ...ids]);
        try {
          // What she is saying into one of these goes with it.
          if (!comment && !(await endSpeaking(batch))) throw new Error(NOT_RECOGNIZED);
          if (!comment) await keepEdits(conversationId, going, save);
          // One that failed is told on its card and here: nothing goes without it.
          picks = [...picking.current].filter(([, { place }]) => isOfIt(place)).map(([pick]) => pick);
          await Promise.all(picks);
          const { declined } = await change({
            conversationId, action: "send", runId: crypto.randomUUID(),
            ...(comment ? { comment, ...picturesOf(conversationId, comment) } : { batch }), ...(published?.length ? { papers: [...published] } : {})
          });
          if (declined) return false;
        } finally {
          setSending((all) => all.filter((id) => !ids.includes(id)));
        }
        if (!comment && (isAnswered || picks.length > 0)) endPaperSteps(batch);
        answers.sent();
        return true;
      }
    };
  }, [conversationId, members, waiting, read, comments, sent, sending, answers, change]);
}
