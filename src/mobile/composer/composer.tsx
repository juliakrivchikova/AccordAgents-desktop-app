import { StopIcon } from "@phosphor-icons/react";
import { useCallback, useRef, useState } from "react";
import { nativeGoalOf } from "../../shared/nativeGoalCommand";
import { usePhone } from "../app/nav";
import { Foot } from "../app/screen";
import type { Draft, DraftPlace } from "../data/drafts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import type { NewEntry, Payloads } from "../queue/entry";
import { deliveryOf } from "../queue/message";
import { sendMessage, stopRequest, stopTurn } from "../queue/operations";
import { mainSessionOf, stopOf } from "../view/members";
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
  const { cards, data, drafts, queue, rows, server } = usePhone();
  const { threadRootId, memberId } = to;
  const place = placeOf({ chat, to });
  const draft = useStore(drafts.all)[place];
  const { entries } = useStore(queue.state);
  const main = mainSessionOf(chat);
  // A session is written to by its place, whatever "@" the text holds.
  const session = memberId ?? (threadRootId ? undefined : main);
  // Whom words without a name are for is read from the messages before them: without those they would go to nobody.
  const isRead = useStore(data.opened, (all) => isChatRead(chat.id, all[chat.id]?.page, entries));
  const held = useStore(cards);
  const stop = useStore(rows, (all) => session ? stopOf({ chat, rows: all, cards: held, entries }, session, Date.now()) : undefined);
  const isKeeping = useRef(false);
  const [failure, setFailure] = useState<{ words: string; draft: Draft | undefined }>();

  /** The server reads whom a message is for from its text, and knows neither threads nor sessions: it gets the names the phone has found. */
  const askCommands = useCallback((query: string, text: string) => {
    const { targets, unknownHandles } = deliveryOf(chat, rows.get(), messageIn({ text }, threadRootId, session));
    const names = targets.flatMap((id) => chat.members?.find((member) => member.id === id)?.mentionHandle ?? []);
    return server.composer(chat.id, query, unknownHandles.length > 0 || names.length === 0 ? text : names.map((name) => `@${name}`).join(" "));
  }, [chat, rows, server, session, threadRootId]);

  if (memberId && !chat.members?.some(({ id }) => id === memberId)) return null;

  const keep = async (written: NewEntry[]): Promise<boolean> => {
    // A second tap before it is on the disk is the same tap.
    if (isKeeping.current) return false;
    isKeeping.current = true;
    try {
      await queue.add(written);
      return true;
    } catch (error) {
      setFailure({ words: `Not sent. ${failureOf(error).reason}`, draft });
      return false;
    } finally {
      isKeeping.current = false;
    }
  };
  const send = async (): Promise<void> => {
    const payload = messageIn(draft ?? {}, threadRootId, session);
    const written = sendMessage(chat, rows.get(), payload);
    const handles = written[0]!.hubDelivery!.targets.flatMap((id) => chat.members?.find((member) => member.id === id)?.handle ?? []);
    const { refusal } = nativeGoalOf(payload.content, handles);
    if (refusal) setFailure({ words: refusal, draft });
    else if (await keep(written)) {
      drafts.clear(place, draft);
      // The keyboard has nothing left to do, and would stand over the answer.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      onSent();
    }
  };
  return (
    <Foot className="[@container_usable_(height<240px)]:py-0">
      {failure && failure.draft === draft && <div className="pb-2"><StatusLine tone="danger">{failure.words}</StatusLine></div>}
      <MessageField
        place={place}
        label={threadRootId ? "Add a reply" : memberId ? "Message this member" : main ? "Ask anything" : "Message the room"}
        members={session ? undefined : chat.members}
        commands={askCommands}
        autoFocus={autoFocus}
        blocked={session || isRead ? undefined : ""}
        tools={stop && session && (
          <Button variant="text" className="gap-1 px-2 text-ui-danger" busy={stop.sent} aria-label={stop.sent ? "Stopping" : memberId ? "Stop this member" : "Stop"}
            onClick={() => void keep([...stop.turns.flatMap((turn) => stopTurn(chat.id, { ...turn, memberStop: true })), ...stop.requests.flatMap((id) => stopRequest(chat.id, id, session))])}>
            <StopIcon weight="fill" className="size-3.5" />Stop
          </Button>
        )}
        onSend={() => void send()}
      />
    </Foot>
  );
};
