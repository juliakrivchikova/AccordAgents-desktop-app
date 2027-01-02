import { useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { batchKey } from "../../../shared/chatComments";
import { isLockedChange } from "../../../shared/lockedChange";
import { WHY_KEPT } from "../../../shared/lockedChangeWords";
import type { ChatComment } from "../../../shared/types";
import { t, tc, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { dropSpeaking, endSpeaking, useIsSpeakingInto } from "../chat/speaking-field";
import { useChatComposerImages } from "../chat/use-chat-composer-images";
import { WritingField } from "../chat/writing-field";
import { AppSelect } from "../primitives";
import { ChatCommentsContext } from "./chat-comments-context";
import { addWords, canSend, commentComposer, draftedComment, draftNow, draftPictures, readKeptPictures, whileGoing, type CommentDraft } from "./use-comment-drafts";

interface CommentBoxProps {
  draft: CommentDraft;
  /** Who it is for unless the User picks another member. */
  defaultTo?: string;
  /** Takes no focus as it is drawn: the User did not open it just now. */
  quiet?: boolean;
  onChange: (next: { text: string } | { to: string }) => void;
  onClose: () => void;
}

/** Where a comment is written: its text and pictures, who gets it, and whether
 *  it goes at once or waits with the others. */
export const CommentBox = ({ draft, defaultTo, quiet, onChange, onClose }: CommentBoxProps): JSX.Element | null => {
  const chat = useContext(ChatCommentsContext);
  const field = useRef<HTMLTextAreaElement>(null);
  useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The editor would scroll to the top for a field focused by itself.
  useEffect(() => {
    if (quiet) return;
    const { current } = field;
    current?.focus({ preventScroll: true });
    current?.setSelectionRange(current.value.length, current.value.length);
  }, []);
  useEffect(() => { if (chat) void readKeptPictures(chat.conversationId, draft.id); }, [chat?.conversationId, draft.id]);
  const files = useChatComposerImages(chat && commentComposer(chat.conversationId, draft.id), undefined, true);
  const { pendingImages: pictures } = files;
  const isSpeaking = useIsSpeakingInto(draft.id);
  const to = chat?.recipient(draft.to ?? defaultTo);
  if (!chat || !to) return null;
  // An answer to a question takes none.
  const takesPictures = draft.place.kind !== "decision";
  const empty = !draft.text.trim() && pictures.length === 0 && !isSpeaking;
  const sendable = canSend(draft, pictures) || (isSpeaking && pictures.every(({ status }) => status === "ready"));
  // An answer that its paper keeps goes with Send all, to the paper's author.
  const isKept = draft.place.kind === "decision" && chat.keepsAnswers(draft.place.artifactId);
  const isRefusal = draft.place.kind === "decision" && isLockedChange(draft.place);
  const finish = async (act: (comment: ChatComment) => Promise<unknown>): Promise<void> => {
    if (!sendable || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      // What she is saying is part of it, or it is not sent.
      const isWhole = await endSpeaking(draft.id);
      const now = draftNow(chat.conversationId, draft.id);
      if (!isWhole || !now || !canSend(now, draftPictures(chat.conversationId, draft.id))) return setBusy(false);
      await whileGoing(draft.id, () => act(draftedComment(now, to.id)));
      onClose();
    } catch (cause) {
      setError(cleanIpcError(cause));
      setBusy(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void finish(chat.save);
    }
    if (event.key === "Escape" && empty) onClose();
  };
  return (
    <WritingField
      ref={field}
      frameClassName="comment-box"
      frameTestId="comment-box"
      className="max-h-60 min-h-10"
      aria-label={t(isRefusal ? WHY_KEPT : "Comment")}
      placeholder={t(isRefusal ? WHY_KEPT : "Write a comment")}
      value={draft.text}
      readOnly={busy}
      // Kept as every draft is (use-comment-drafts.ts): closing the panel loses nothing.
      data-kept=""
      // One that waits already goes with its batch as it reads then: a new one does not.
      names={draft.editing ? [draft.id, batchKey(draft.place)] : [draft.id]}
      onLate={(add) => addWords(chat.conversationId, draft.id, add)}
      onValueChange={(text) => { onChange({ text }); setError(undefined); }}
      onKeyDown={onKeyDown}
      files={takesPictures ? files : undefined}
      problem={error}
      recipient={!isKept && <AppSelect
        variant="ghost"
        size="sm"
        className="-ml-1.5 min-w-0 px-1.5 text-ui-12 text-ui-text-2"
        ariaLabel={t("Send the comment to")}
        placeholder=""
        prefix={tc("comment", "To")}
        value={to.id}
        disabled={busy}
        options={chat.members.map((member) => ({ value: member.id, label: member.name, icon: <ChatProviderMark member={member.provider} /> }))}
        onValueChange={(id) => onChange({ to: id })}
      />}
    >
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { dropSpeaking(draft.id); onClose(); }}>{t("Cancel")}</Button>
      {!isKept && <Button type="button" variant="outline" size="sm" disabled={!sendable || busy} onClick={() => void finish((comment) => chat.send({ comment }))}>{t("Send")}</Button>}
      <Button type="button" size="sm" disabled={!sendable || busy} onClick={() => void finish(chat.save)}>{t(draft.editing ? "Save" : "Add comment")}</Button>
    </WritingField>
  );
};
