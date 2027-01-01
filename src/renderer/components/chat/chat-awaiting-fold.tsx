import { useLayoutEffect, useRef, type ReactNode } from "react";
import { CaretUpIcon, ChatCircleDotsIcon, type IconProps } from "@phosphor-icons/react";

import type { ChatAwaitingItem } from "../../../shared/awaitingItems";
import { taskAge } from "../../../shared/taskView";
import type { ChatParticipant } from "../../../shared/types";
import { usedApprovalLine } from "../../../shared/usedCardView";
import { chatUserQuestionSet, userQuestionSummary } from "../../../shared/userQuestions";
import { useMinuteNow } from "../../lib/use-minute-now";
import { chatParticipantReference } from "../conversation/conversation-display";
import { IconButton } from "../primitives";
import { t, useLocale } from "@/renderer/lib/i18n";
import { approvalPreviewText } from "./chat-approval-texts";
import { ChatCardRow } from "./chat-card-row";
import { shownQuestionSet } from "./question-words";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";

type FoldingItem = Exclude<ChatAwaitingItem, { kind: "alert" }>;

interface ChatAwaitingFoldProps {
  item: FoldingItem;
  participants: readonly ChatParticipant[];
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/** A card above the composer that folds into one line and still waits (the
 *  User, 2026-12-26): the caret at its corner folds it, the line opens it.
 *  Folded, it keeps what was picked and typed in it. */
export const ChatAwaitingFold = ({ item, participants, open, onToggle, children }: ChatAwaitingFoldProps): JSX.Element => {
  useLocale();
  const place = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const toggle = (): void => {
    pressed.current = true;
    onToggle();
  };
  // The control pressed is gone: the one that undoes it takes the focus.
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    place.current?.querySelector<HTMLElement>(open ? ".chat-awaiting-fold-caret" : ".chat-card-row")?.focus({ preventScroll: true });
  }, [open]);
  return (
    <div className="chat-awaiting-fold" ref={place} data-open={open || undefined}>
      {!open && <ChatAwaitingLine item={item} participants={participants} onOpen={toggle} />}
      <div hidden={!open}>{children}</div>
      {open && <IconButton icon={CaretUpIcon} size="xs" label={t("Collapse")} className="chat-awaiting-fold-caret" onClick={toggle} />}
    </div>
  );
};

const WaitingIcon = (props: IconProps): JSX.Element => <ChatCircleDotsIcon {...props} weight="fill" />;

/** What it asks, who asked and how long it waits. */
const ChatAwaitingLine = ({ item, participants, onOpen }: { item: FoldingItem; participants: readonly ChatParticipant[]; onOpen: () => void }): JSX.Element => {
  useLocale();
  const now = useMinuteNow();
  const appText = useSessionsViewText();
  const handle = item.kind === "approval" ? item.approval.requesterHandle : item.kind === "sign" ? item.sign.request.by : participants.find((member) => member.id === item.message.participantId)?.handle;
  const who = useSessionsViewLabel()(handle ? chatParticipantReference(handle) : "");
  const set = item.kind === "approval" ? chatUserQuestionSet(item.approval.request) : undefined;
  // A question is a member's own words; the rest are the app's about members.
  const preview = item.kind === "choice" ? item.choice.question
    : item.kind === "sign" ? `${item.sign.name} v${item.sign.request.version}`
    : set ? userQuestionSummary(shownQuestionSet(item.approval, set))
      : approvalPreviewText(item.approval, usedApprovalLine(item.approval).preview, appText);
  const waits = t("waits {age}", { age: t(taskAge(Math.max(0, now - Date.parse(item.askedAt)))) });
  return <ChatCardRow icon={WaitingIcon as typeof ChatCircleDotsIcon} preview={preview} outcome={who} outcomeEnd={who ? ` · ${waits}` : waits} open={false} onToggle={onOpen} />;
};
