import { StopIcon } from "@phosphor-icons/react";
import { useRef } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { SESSIONS_UNTITLED_MEMBER, type SessionsWorkStatus } from "../../shared/mainSessionView";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { useNav, usePhone } from "../app/nav";
import { Body, Dock, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { MessageList, type MessageListHandle } from "../chat/message-list";
import { Composer } from "../composer/composer";
import type { Load } from "../data/load";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Dot, ProviderMark, type Tone } from "../kit/marks";
import { Empty, Loading } from "../kit/status";
import { ChatMenu } from "../members/chat-menu";
import { SendLogButton } from "../settings/send-log-button";
import { memberItems } from "../view/session-items";
import { sessionState, type SessionMember, type SessionState } from "../view/sessions";
import { Item } from "./session-item";
import { useReading } from "./sessions-timeline";
import { Elapsed } from "./turn-head";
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
  if (!words && !stop) return null;
  const { tone, ink } = TONES[status];
  return (
    <div className="flex min-h-11 items-center gap-2 border-t border-ui-border-subtle ps-4 pe-2 compact:hidden">
      <span className={cn("flex min-w-0 flex-1 items-center gap-2 text-note", ink)}>
        {status === "running" ? <Spinner size={14} className="shrink-0" /> : <Dot tone={tone} />}
        <span className="min-w-0">{words}{since && <> for <Elapsed since={since} /></>}</span>
      </span>
      {stop && (
        <Button variant="text" className="shrink-0" disabled={stop.stopping} onClick={stop.stop}>
          {!stop.stopping && <StopIcon weight="fill" />}{stop.stopping ? "Stopping…" : "Stop"}
        </Button>
      )}
    </div>
  );
};

/** One named by a link or a task, of whom no message on this phone says more. */
const unknownMember = (id: string): SessionMember => ({ id, handle: "", title: SESSIONS_UNTITLED_MEMBER });

/** The session of one member: its task, its messages and a composer that writes to it alone. */
export const SessionScreen = ({ chatId, memberId, messageId }: { chatId: string; memberId: string; messageId?: string }): JSX.Element => {
  const nav = useNav();
  const phone = usePhone();
  const title = useRef<HTMLButtonElement>(null);
  const list = useRef<MessageListHandle>(null);
  const { opened, list: reading } = useReading(chatId);
  const isMenuOpen = useStore(nav.where, ({ layers }) => layers.some((layer) => layer.name === "chat-menu"));
  const session = useStore(phone.sessions, (sessions) => {
    if (sessions?.chat.id !== chatId) return undefined;
    const member = sessions.members.get(memberId) ?? unknownMember(memberId);
    return { chat: sessions.chat, member, state: sessionState(sessions, member), items: memberItems(sessions, memberId) };
  });
  if (!session || (!opened?.page && !session.member.member)) return <><Header title="Session" /><Body><Unread load={opened?.newest} onRetry={reading.onRefresh} /></Body></>;
  const { chat, member, state, items } = session;
  const isHere = member.member !== undefined;
  return (
    <>
      <Header
        title={member.title}
        detail={<span className="flex items-start gap-1.5">{member.kind && <span className="flex h-lh items-center"><ProviderMark provider={member.kind} size={14} /></span>}{state.detail}</span>}
        failure={opened?.page && opened.newest.state === "failed" ? { text: opened.newest.failure.reason, onRetry: reading.onRefresh } : undefined}
        menu={isHere ? { anchor: title, open: isMenuOpen, onOpen: () => nav.show({ name: "chat-menu" }) } : undefined}
        tools={<SendLogButton />}
      >
        <State memberId={memberId} state={state} />
      </Header>
      {items.length > 0
        ? <MessageList items={items} keyOf={(item) => item.id} draw={(item) => <Item item={item} chat={chat} />} landOn={messageId} handle={list} {...reading} />
        : <Body onRefresh={reading.onRefresh}>{opened?.page ? <Empty title="Nothing in this session yet." /> : <Unread load={opened?.newest} onRetry={reading.onRefresh} />}</Body>}
      {isHere && (
        <>
          <Dock>
            <UrgentAlerts chatId={chat.id} />
            <WaitingRequests chat={chat} memberId={memberId} />
          </Dock>
          <Composer chat={chat} to={{ memberId }} onSent={() => list.current?.toEnd()} />
          <ChatMenu chat={chat} anchor={title} memberId={memberId} />
        </>
      )}
    </>
  );
};

/** Before any message of the chat is on this phone. */
const Unread = ({ load, onRetry }: { load: Load | undefined; onRetry: () => void }): JSX.Element => load?.state === "failed"
  ? <Empty title="This session did not load" note={load.failure.reason} action={<Button onClick={onRetry}>Try again</Button>} />
  : <Loading label="Loading the session" />;
