import { useContext, useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";

import { useArrivalClass, useSettled } from "@/components/ui/use-arrival";
import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { AppSettings, ChatAppToolApproval, ChatMessage, ChatParticipant } from "../../../shared/types";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { PaperSignCard } from "../artifacts/paper-sign-card";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { WaitingRows } from "../comments/waiting-rows";
import { waitingRows } from "../comments/waiting-rows-model";
import { authorForMessage } from "../conversation/conversation-display";
import { ChatAppToolApprovalList } from "./chat-app-tool-approvals";
import { ChatAwaitingFold } from "./chat-awaiting-fold";
import { useAwaitingFolds } from "./chat-card-folds";
import { ChatChoiceCard } from "./chat-choice-card";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import { ChatSessionsChoiceRow, type ChatSessionsTimelineContext } from "./chat-sessions-timeline-row";
import { ChatUrgentAlertCard } from "./chat-urgent-alert-card";
import { awaitingPapers, type ChatAwaitingItem } from "../../../shared/awaitingItems";

interface ChatAwaitingDockSlotProps {
  items: readonly ChatAwaitingItem[];
  /** The chat's messages: once she wrote after a task's card, it is folded. */
  messages: readonly ChatMessage[];
  conversationId: string;
  participants: ChatParticipant[];
  settings: Pick<AppSettings, "chatParticipantConfigs" | "cliProviderHosts" | "chatRoleConfigs">;
  submittingApprovalIds: ReadonlySet<string>;
  submittingChoiceIds: ReadonlySet<string>;
  onRespondToAppToolApproval: NonNullable<ChatMessageItemProps["onRespondToAppToolApproval"]>;
  onRespondToChoice: ChatMessageItemProps["onRespondToChoice"];
  /** The sessions view: a member's choice names the member and opens its session. */
  sessions?: ChatSessionsTimelineContext;
  /** The reader is at the latest message: keep her there as the dock's height changes. */
  keepAtLatest?: () => void;
  /** The User's comments that are not sent stand here too, and went out. */
  onCommentsSent?: () => void;
  children?: ReactNode;
}

/**
 * The cards that wait for the User's answer, right above the composer (the
 * Accord above them), in the order they were asked: chatAwaitingItems. One
 * stands open, the others are lines under it (useAwaitingFolds); under them
 * the papers that ask and what of her comments is not sent (WaitingRows). The
 * area is height-limited and scrolls, so cards never cover the chat (why the
 * phone's strip was removed on 2026-09-24), and nothing in it is focused
 * from script (that raised the phone's keyboard over its fields).
 */
export const ChatAwaitingDockSlot = (props: ChatAwaitingDockSlotProps): JSX.Element => {
  useLocale();
  const wrapRef = useRef<HTMLDivElement>(null);
  const keepAtLatest = useRef(props.keepAtLatest);
  keepAtLatest.current = props.keepAtLatest;
  const settled = useSettled(props.conversationId);
  const { papers, cards } = useMemo(() => awaitingPapers(props.items), [props.items]);
  const comments = useContext(ChatCommentsContext);
  const known = useContext(ArtifactsContext)?.byId;
  const batch = props.onCommentsSent && comments?.waiting;
  const rows = useMemo(() => waitingRows(papers, batch ?? [], comments?.sent ?? [], known, comments?.underway), [papers, batch, comments?.sent, known, comments?.underway]);
  const pinned = cards.length > 0 || rows.length > 0;
  const { open, toggle } = useAwaitingFolds(cards, props.messages);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return undefined;
    let height = wrap.offsetHeight;
    keepAtLatest.current?.();
    const observer = new ResizeObserver(() => {
      if (wrap.offsetHeight === height) return;
      height = wrap.offsetHeight;
      keepAtLatest.current?.();
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [pinned]);
  // The same wrapper with or without cards, so the Accord and the jump to
  // the latest message under it are not made again as cards come and go.
  return (
    <div className={`chat-awaiting-dock-wrap${pinned ? "" : " is-empty"}`} ref={wrapRef}>
      {props.children}
      {cards.length > 0 && (
        // The 6px a card rises from is room of the dock's own, under the composer: past its end it would show a scrollbar.
        <div className="chat-awaiting-dock -mb-1.5 pb-1.5" role="region" aria-label={t("Waiting for your answer")} data-testid="chat-awaiting-dock"
          style={{ "--awaiting-lines": cards.length - open.size } as CSSProperties}>
          {cards.map((item) => (
            <ChatAwaitingDockItem key={item.id} kind={item.kind} arrives={settled}>
              {item.kind === "alert" ? <ChatAwaitingCard item={item} {...props} /> : (
                <ChatAwaitingFold item={item} participants={props.participants} open={open.has(item.id)} onToggle={() => toggle(item.id)}>
                  <ChatAwaitingCard item={item} {...props} />
                </ChatAwaitingFold>
              )}
            </ChatAwaitingDockItem>
          ))}
        </div>
      )}
      {rows.length > 0 && <WaitingRows rows={rows} arrives={settled} onSent={props.onCommentsSent} />}
    </div>
  );
};

const ChatAwaitingDockItem = (props: { kind: ChatAwaitingItem["kind"]; arrives: boolean; children: ReactNode }): JSX.Element => (
  <div className={cn("chat-awaiting-dock-item", useArrivalClass(props.arrives))} data-awaiting-kind={props.kind}>{props.children}</div>
);

const ChatAwaitingCard = (props: ChatAwaitingDockSlotProps & { item: ChatAwaitingItem }): JSX.Element => {
  const { item } = props;
  switch (item.kind) {
    case "approval":
      return <ChatAwaitingApproval approval={item.approval} {...props} />;
    case "sign":
      return <PaperSignCard sign={item.sign} conversationId={props.conversationId} participants={props.participants} />;
    case "alert":
      return (
        <ChatUrgentAlertCard
          conversationId={props.conversationId}
          message={item.message}
          alert={item.alert}
          participant={props.participants.find((participant) => participant.id === item.message.participantId)}
        />
      );
    case "choice": {
      const { message, choice } = item;
      const sessions = props.sessions;
      if (sessions && message.participantId && message.participantId !== sessions.sessions.mainSessionId) {
        return (
          <ChatSessionsChoiceRow
            message={message}
            conversationId={props.conversationId}
            title={sessions.sessions.memberTitle(message.participantId)}
            participant={props.participants.find((participant) => participant.id === message.participantId)}
            submittingChoiceIds={props.submittingChoiceIds}
            onRespondToChoice={props.onRespondToChoice}
            onOpenMember={sessions.onOpenMember}
          />
        );
      }
      return (
        <ChatChoiceCard
          choice={choice}
          conversationId={props.conversationId}
          requesterLabel={authorForMessage(message, "chat")}
          submitting={props.submittingChoiceIds.has(choice.id)}
          onConfirm={(response) => props.onRespondToChoice(message.id, choice.id, response)}
        />
      );
    }
  }
};

const ChatAwaitingApproval = (props: ChatAwaitingDockSlotProps & { approval: ChatAppToolApproval }): JSX.Element => (
  <ChatAppToolApprovalList
    approvals={[props.approval]}
    participants={props.participants}
    savedParticipants={props.settings.chatParticipantConfigs}
    cliProviderHosts={props.settings.cliProviderHosts}
    roles={props.settings.chatRoleConfigs}
    submittingIds={props.submittingApprovalIds}
    onRespond={props.onRespondToAppToolApproval}
  />
);
