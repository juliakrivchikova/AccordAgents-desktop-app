import { useContext, useState } from "react";
import { CaretDownIcon, CaretUpIcon, ChatTextIcon, PencilSimpleIcon, QuestionIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { useArrivalClass } from "@/components/ui/use-arrival";
import { cn } from "@/lib/utils";
import { isDecisionComment } from "../../../shared/chatComments";
import type { ChatComment } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { IconButton } from "../primitives";
import { ChatCommentsContext, type CommentMember } from "./chat-comments-context";
import { CommentBox } from "./comment-box";
import { useCommentRemoval } from "./comment-card";
import { commentWords, placeLabel } from "./comment-words";
import { draftedComment, useCommentDrafts } from "./use-comment-drafts";

interface CommentBatchProps {
  /** Put there while the chat is on screen: it rises in. */
  arrives: boolean;
  onSent: () => void;
}

/** What waits to be sent in this chat, above the composer: each member gets its own as one message. */
export const CommentBatch = ({ arrives, onSent }: CommentBatchProps): JSX.Element | null => {
  useLocale();
  const chat = useContext(ChatCommentsContext);
  const { drafts, open: openDraft, change, close } = useCommentDrafts(chat?.conversationId);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const arrival = useArrivalClass(arrives);
  if (!chat) return null;
  const { waiting } = chat;
  const sendAll = async (): Promise<void> => {
    setSending(true);
    setProblem(undefined);
    try {
      // One being edited goes as it reads now.
      for (const { id, to } of waiting) {
        const edit = drafts.find((draft) => draft.id === id);
        if (edit?.text.trim()) await chat.save(draftedComment(edit, edit.to ?? to));
        if (edit) close(id);
      }
      await chat.send();
      onSent();
    } catch (cause) {
      setProblem(cleanIpcError(cause));
    }
    setSending(false);
  };
  return (
    <div className="comment-batch-dock">
    <section className={cn("comment-batch", arrival)} aria-label={t("Comments to send")} data-testid="comment-batch">
      <div className="comment-batch-head">
        <ChatTextIcon size={16} aria-hidden />
        <strong>{batchLabel(waiting)}</strong>
        <Button type="button" size="sm" disabled={sending} onClick={() => void sendAll()}>{t("Send all")}</Button>
        <IconButton size="xs" icon={open ? CaretDownIcon : CaretUpIcon} label={t(open ? "Hide the comments" : "Show the comments")} aria-expanded={open} onClick={() => setOpen(!open)} />
      </div>
      {problem && <p className="comment-batch-problem" role="alert">{tMessage(problem)}</p>}
      <Fold open={open} motion="fade" className="comment-batch-list">
        {commentsByMember(waiting, chat.recipient).map(({ to, comments }) => (
          <div key={to.id}>
            <h4 className="comment-batch-member"><ChatProviderMark member={to.provider} /> {to.name}</h4>
            {comments.map((comment) => {
              const draft = drafts.find(({ id, editing }) => id === comment.id && editing === "batch");
              return draft
                ? <CommentBox key={comment.id} draft={draft} onChange={(next) => change(draft.id, next)} onClose={() => close(draft.id)} />
                : <WaitingComment key={comment.id} comment={comment} onEdit={() => openDraft({ ...comment, editing: "batch" })} />;
            })}
          </div>
        ))}
      </Fold>
    </section>
    </div>
  );
};

/** "4 comments, 2 answers" */
function batchLabel(waiting: readonly ChatComment[]): string {
  const answerCount = waiting.filter(isDecisionComment).length;
  const commentCount = waiting.length - answerCount;
  const answers = t(answerCount === 1 ? "{count} answer" : "{count} answers", { count: answerCount });
  const comments = t(commentCount === 1 ? "{count} comment" : "{count} comments", { count: commentCount });
  return !answerCount ? comments : !commentCount ? answers : t("{comments}, {answers}", { comments, answers });
}

/** The batch as its members will get it, in the order they were first written to. */
function commentsByMember(waiting: readonly ChatComment[], recipient: (to: string) => CommentMember | undefined): { to: CommentMember; comments: ChatComment[] }[] {
  const groups = new Map<string, { to: CommentMember; comments: ChatComment[] }>();
  for (const comment of waiting) {
    const to = recipient(comment.to);
    if (!to) continue;
    const group = groups.get(to.id) ?? { to, comments: [] };
    group.comments.push(comment);
    groups.set(to.id, group);
  }
  return [...groups.values()];
}

const WaitingComment = ({ comment, onEdit }: { comment: ChatComment; onEdit: () => void }): JSX.Element => {
  useLocale();
  const { remove, removing, problem } = useCommentRemoval(comment.id);
  const Icon = isDecisionComment(comment) ? QuestionIcon : ChatTextIcon;
  return (
    <div className="comment-batch-item" data-testid="comment-batch-item">
      <Icon size={14} aria-hidden />
      <span className="comment-batch-place">{placeLabel(comment.place)}</span>
      <span className="comment-batch-text">{problem ? tMessage(problem) : commentWords(comment)}</span>
      <span className="comment-batch-tools">
        <IconButton size="xs" label={t("Edit")} tooltip={t("Edit")} icon={PencilSimpleIcon} disabled={removing} onClick={onEdit} />
        <IconButton size="xs" label={t("Delete")} tooltip={t("Delete")} icon={TrashIcon} disabled={removing} onClick={remove} />
      </span>
    </div>
  );
};
