import { useContext, useState } from "react";
import { ChatTextIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";

import type { ChatComment } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { IconButton } from "../primitives";
import { ChatCommentsContext } from "./chat-comments-context";
import { CommentImages } from "./comment-picture";

/** Deletes a waiting comment; `problem` says why it could not be. */
export function useCommentRemoval(id: string): { remove: () => void; removing: boolean; problem?: string } {
  const chat = useContext(ChatCommentsContext);
  const [state, setState] = useState<{ removing: boolean; problem?: string }>({ removing: false });
  const remove = (): void => {
    setState({ removing: true });
    void chat?.remove(id).catch((cause: unknown) => setState({ removing: false, problem: cleanIpcError(cause) }));
  };
  return { ...state, remove };
}

/** A written comment under its lines: waiting to be sent, or sent and not done yet. */
export const CommentCard = ({ comment, sent, onEdit }: { comment: ChatComment; sent: boolean; onEdit: () => void }): JSX.Element => {
  useLocale();
  const chat = useContext(ChatCommentsContext);
  const { remove, removing, problem } = useCommentRemoval(comment.id);
  const to = chat?.recipient(comment.to);
  return (
    <div className="comment-card" data-testid="comment-card" data-sent={sent || undefined}>
      <ChatTextIcon size={14} aria-hidden />
      <p>{comment.text}</p>
      {sent ? (
        <span className="comment-card-state">{t("Sent to")} {to && <><ChatProviderMark member={to.provider} /> {to.name}</>}</span>
      ) : (
        <>
          <span className="comment-card-state">{problem ? tMessage(problem) : t("Not sent")}</span>
          <IconButton size="xs" label={t("Edit")} tooltip={t("Edit")} icon={PencilSimpleIcon} disabled={removing} onClick={onEdit} />
          <IconButton size="xs" label={t("Delete")} tooltip={t("Delete")} icon={TrashIcon} disabled={removing} onClick={remove} />
        </>
      )}
      {chat && <CommentImages conversationId={chat.conversationId} images={comment.images} size="message" />}
    </div>
  );
};
