import { usePhone } from "../app/nav";
import type { DraftPlace } from "../data/drafts";
import type { Chat } from "../protocol/chats";
import { sendMessage } from "../queue/operations";
import { MessageField } from "./message-field";

interface ComposerProps {
  chat: Chat;
  /** Where the words go: the chat, a thread of it, or one member's session. Each keeps a draft of its own. */
  to: { threadRootId?: string; memberId?: string };
  /** She came here to write: the field takes the cursor. */
  autoFocus?: boolean;
  /** After what she wrote is in the queue: the list goes to its end. */
  onSent: () => void;
}

const placeOf = ({ chat, to }: Pick<ComposerProps, "chat" | "to">): DraftPlace =>
  to.threadRootId ? `thread:${to.threadRootId}` : to.memberId ? `session:${to.memberId}` : `chat:${chat.id}`;

/** Her message: words, files, mentions and commands, with Send, and Stop while something runs. */
export const Composer = ({ chat, to, autoFocus, onSent }: ComposerProps): JSX.Element => {
  const { drafts, queue, rows } = usePhone();
  const place = placeOf({ chat, to });
  const send = (): void => {
    const content = drafts.all.get()[place]?.text ?? "";
    void queue.add(sendMessage(chat, rows.get(), { content, threadRootId: to.threadRootId }));
    drafts.clear(place);
    onSent();
  };
  return <div className="px-4 py-2"><MessageField place={place} label="Message" members={chat.members} autoFocus={autoFocus} onSend={send} /></div>;
};
