import { useContext, useEffect, useRef } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { SESSIONS_UNTITLED_MEMBER, type SessionsWorkStatus } from "../../shared/mainSessionView";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { leadOn } from "../app/history";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { Body, Dock, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { ChatNotes } from "../chat/chat-notes";
import { Elapsed } from "../chat/message-head";
import { MessageList, type MessageListHandle } from "../chat/message-list";
import { useOpenChat } from "../chat/open-chat";
import { Composer } from "../composer/composer";
import { failureIn } from "../data/load";
import { isRunning } from "../data/page";
import { useLast, useStore } from "../data/store";
import { StopButton } from "../kit/button";
import { Dot, ProviderMark, type Tone } from "../kit/marks";
import { Empty } from "../kit/status";
import { ChatMenu } from "../members/chat-menu";
import { MembersButton } from "../members/members-button";
import { isUnreached } from "../protocol/failures";
import { SendLogButton } from "../settings/send-log-button";
import { memberItems } from "../view/session-items";
import { sessionHolding, sessionState, type SessionMember, type SessionState } from "../view/sessions";
import { Item } from "./session-item";
import { useStop } from "./use-stop";

const TONES: Record<SessionsWorkStatus, { tone: Tone; ink: string }> = {
  running: { tone: "accent", ink: "text-ui-link" },
  waiting: { tone: "warning", ink: "text-ui-warning" },
  done: { tone: "success", ink: "text-ui-text-2" },
  failed: { tone: "danger", ink: "text-ui-danger" },
  stopped: { tone: "quiet", ink: "text-ui-text-2" },
  idle: { tone: "quiet", ink: "text-ui-text-2" }
};

/** What the member does now, and its Stop. With the keyboard open the room is the composer's, which has a Stop too. */
const State = ({ memberId, state: { status, words, since } }: { memberId: string; state: SessionState }): JSX.Element | null => {
  const stop = useStop(memberId);
  // Her message that waits for one that does nothing is what there is to say of it.
  const isAsked = stop !== undefined && status !== "running" && status !== "waiting";
  const said = stop?.isPressed ? "Stopping…" : isAsked ? "Not started yet" : words;
  if (!said) return null;
  const { tone, ink } = TONES[isAsked ? "idle" : status];
  return (
    <div className="flex min-h-11 items-center gap-2 border-t border-ui-border-subtle ps-4 pe-2 compact:hidden">
      <span className={cn("flex min-w-0 flex-1 items-center gap-2 text-note", ink)}>
        {status === "running" ? <Spinner size={14} className="shrink-0" /> : <Dot tone={tone} />}
        <span className="min-w-0">{said}{since && !stop?.isPressed && <> for <Elapsed since={since} /></>}</span>
      </span>
      {stop && <StopButton busy={stop.isPressed} onClick={stop.press} />}
    </div>
  );
};

/** One named by a link or a task, of whom no message on this phone says more. */
const unknownMember = (id: string): SessionMember => ({ id, handle: "", title: SESSIONS_UNTITLED_MEMBER });

/** A notice was tapped while this session was open. Its message may stand elsewhere, which only its row tells. */
const useElsewhere = (chatId: string, messageId: string | undefined, isElsewhere: boolean): void => {
  const nav = useNav();
  const { top } = useContext(ScreenContext);
  useEffect(() => {
    if (isElsewhere && top) leadOn(nav, () => nav.open([{ kind: "chat", chatId, messageId }]));
  }, [nav, chatId, messageId, isElsewhere, top]);
};

/** The session of one member: its task, its messages and a composer that writes to it alone. */
export const SessionScreen = ({ chatId, memberId, messageId }: { chatId: string; memberId: string; messageId?: string }): JSX.Element => {
  const phone = usePhone();
  const title = useRef<HTMLDivElement>(null);
  const list = useRef<MessageListHandle>(null);
  // What it writes now may have gone above the newest page.
  const running = useStore(phone.chat, (chat) => chat?.id === chatId ? chat.activity?.find((answer) => isRunning(answer) && answer.participantId === memberId)?.id : undefined);
  const { page, newest, earlier, refresh } = useOpenChat(chatId, messageId, running);
  const session = useLast(useStore(phone.sessions, (sessions) => {
    if (sessions?.chat.id !== chatId) return undefined;
    const member = sessions.members.get(memberId) ?? unknownMember(memberId);
    const items = memberItems(sessions, memberId);
    const isElsewhere = messageId !== undefined && sessions.messagesById.has(messageId) && sessionHolding(sessions, messageId) !== memberId && !items.some(({ id }) => id === messageId);
    return { chat: sessions.chat, member, state: sessionState(sessions, member), items, isElsewhere };
  }));
  useElsewhere(chatId, messageId, session?.isElsewhere === true);
  /** Before any message of the chat is on this phone. */
  const unread = <ReadState loading="Loading the session" failed="This session did not load" load={newest} onRetry={refresh} />;
  if (!session || (!page && !session.member.member)) return <><Header title="Session" /><Body>{unread}</Body></>;
  const { chat, member, state, items } = session;
  const isHere = member.member !== undefined;
  const failed = failureIn(newest);
  return (
    <ChatNotes chatId={chatId} memberId={memberId}>
      <Header
        title={member.title}
        detail={page?.archived ? "Archived" : <span className="flex items-start gap-1.5">{member.kind && <span className="flex h-lh items-center"><ProviderMark provider={member.kind} size={14} /></span>}{state.detail}</span>}
        failure={page && failed && !isUnreached(failed) ? { text: failed.reason, onRetry: refresh } : undefined}
        menu={isHere ? { anchor: title, layer: "chat-menu" } : undefined}
        tools={<><SendLogButton /><MembersButton chat={chat} /></>}
      >
        <State memberId={memberId} state={state} />
      </Header>
      {items.length > 0 || earlier
        ? <MessageList items={items} keyOf={(item) => item.id} draw={(item) => <Item item={item} chat={chat} />} landOn={messageId} earlier={earlier} onRefresh={refresh} handle={list} />
        : <Body onRefresh={refresh}>{page ? <Empty title="Nothing in this session yet." /> : unread}</Body>}
      <Dock>
        <UrgentAlerts chatId={chat.id} />
        <WaitingRequests chat={chat} memberId={memberId} />
      </Dock>
      {isHere && (
        <>
          <Composer chat={chat} to={{ memberId }} onSent={() => list.current?.toEnd()} />
          <ChatMenu chat={chat} anchor={title} memberId={memberId} />
        </>
      )}
    </ChatNotes>
  );
};
