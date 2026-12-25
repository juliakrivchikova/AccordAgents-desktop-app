import { StopIcon } from "@phosphor-icons/react";
import { useCallback, useRef } from "react";
import { Spinner } from "@/components/ui/spinner";
import { extractChatMentions } from "../../shared/chatDeliveryPolicy";
import { nativeGoalOf } from "../../shared/nativeGoalCommand";
import { usePhone } from "../app/nav";
import { Foot } from "../app/screen";
import type { Draft, DraftPlace } from "../data/drafts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import type { Payloads } from "../queue/entry";
import { deliveryOf } from "../queue/message";
import { sendMessage } from "../queue/operations";
import { useStop } from "../sessions/use-stop";
import { mainSessionOf } from "../view/members";
import { isChatRead } from "../view/rows";
import { MessageField } from "./message-field";
import { skillsStillNamed } from "./suggestions";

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

const messageIn = ({ text = "", skills = [], files = [] }: Draft, threadRootId: string | undefined, session: string | undefined): Payloads["message.created"] => {
  const content = text.trim();
  const skillMentions = skillsStillNamed(skills, content);
  return {
    content,
    ...(threadRootId ? { threadRootId } : {}),
    ...(session ? { targetParticipantIds: [session] } : {}),
    ...(skillMentions.length > 0 ? { skillMentions } : {}),
    ...(files.length > 0 ? { attachments: files } : {})
  };
};

/** Her message: words, files, mentions and commands, with Send, and Stop while the session it writes to runs. */
export const Composer = ({ chat, to, autoFocus, onSent }: ComposerProps): JSX.Element | null => {
  const { data, drafts, queue, rows, server } = usePhone();
  const { threadRootId, memberId } = to;
  const place = placeOf({ chat, to });
  const draft = useStore(drafts.all)[place];
  const main = mainSessionOf(chat);
  // A session is written to by its place, whatever "@" the text holds.
  const session = memberId ?? (threadRootId ? undefined : main);
  const { entries } = useStore(queue.state);
  const isRead = useStore(data.opened, (all) => isChatRead(chat.id, all[chat.id]?.page, entries));
  // Whom words without a name are for is read from the messages before them.
  const isAddressed = session !== undefined || isRead || extractChatMentions(draft?.text ?? "").length > 0;
  const stop = useStop(session);
  const isSending = useRef(false);
  const ask = useCallback((query: string, audience: string) => server.composer(chat.id, query, audience), [server, chat.id]);

  if (memberId && !chat.members?.some(({ id }) => id === memberId)) return null;

  const membersOf = (ids: readonly string[]) => ids.flatMap((id) => chat.members?.find((member) => member.id === id) ?? []);
  /** The server knows neither threads nor sessions: it gets the names the phone has found. */
  const audienceOf = (text: string): string => {
    const { targets, unknownHandles } = deliveryOf(chat, rows.get(), messageIn({ text }, threadRootId, session));
    return unknownHandles.length > 0 || targets.length === 0 ? text : membersOf(targets).map(({ mentionHandle }) => `@${mentionHandle}`).join(" ");
  };
  const send = async (): Promise<void> => {
    // A second tap before it is on the disk is the same tap.
    if (isSending.current) return;
    const payload = messageIn(draft ?? {}, threadRootId, session);
    const written = sendMessage(chat, rows.get(), payload);
    const { refusal } = nativeGoalOf(payload.content, membersOf(written[0]!.hubDelivery!.targets).map(({ handle }) => handle));
    if (refusal) return drafts.change(place, { problem: refusal });
    isSending.current = true;
    try {
      await queue.add(written);
      drafts.clear(place, draft);
      // The keyboard has nothing left to do, and would stand over the answer.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      onSent();
    } catch (error) {
      drafts.change(place, { problem: `Not sent. ${failureOf(error).reason}` });
    } finally {
      isSending.current = false;
    }
  };
  return (
    <Foot className="[@container_usable_(height<240px)]:py-0">
      <MessageField
        place={place}
        chatId={chat.id}
        label={threadRootId ? "Add a reply" : memberId ? "Message this member" : main ? "Ask anything" : "Message the room"}
        members={session ? undefined : chat.members}
        commands={{ audienceOf, ask }}
        autoFocus={autoFocus}
        blocked={!chat.members ? "This phone does not know yet who is in this chat." : isAddressed ? undefined : "This phone has not read this chat yet. Use @ to say who this is for."}
        tools={stop && (
          <Button variant="text" className="gap-1 px-2 text-ui-danger" disabled={stop.isPressed} aria-label={memberId && !stop.isPressed ? "Stop this member" : undefined} onClick={stop.press}>
            {stop.isPressed ? <><Spinner />Stopping</> : <><StopIcon weight="fill" className="size-3.5" />Stop</>}
          </Button>
        )}
        onSend={() => void send()}
      />
    </Foot>
  );
};
