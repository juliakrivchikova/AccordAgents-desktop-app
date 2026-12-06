import { act, create, type ReactTestInstance } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage, ChatViewMode, Conversation } from "../../../shared/types";
import { ChatMessageItem } from "./chat-message-item";
import { ChatSessionsPresentationContext } from "./chat-member-mark";
import type { ChatParticipantRosterStatus } from "./chat-roster-status";
import { ChatSessionsTimelineRow } from "./chat-sessions-timeline-row";
import { useChatSessionsView, type ChatSessionsView } from "./use-chat-sessions-view";
import { DREW, GERA, PARTICIPANTS, TAYLOR, disclosure } from "./chat-sessions-fixtures.test";

export const noop = (): void => undefined;
export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
export const hasClass = (name: string) => (node: ReactTestInstance): boolean =>
  typeof node.type === "string" && typeof node.props.className === "string" && node.props.className.split(/\s+/).includes(name);

export const STATUSES = new Map<string, ChatParticipantRosterStatus>([[DREW.id, "running"], [GERA.id, "idle"], [TAYLOR.id, "pending"]]);

export function sessionsOf(conversation: Conversation, view: ChatViewMode = "sessions"): ChatSessionsView | undefined {
  let result: ChatSessionsView | undefined;
  function Harness(): null {
    result = useChatSessionsView({
      conversation,
      view,
      participants: conversation.metadata.participants as typeof PARTICIPANTS,
      participantStatusById: STATUSES
    });
    return null;
  }
  const renderer = create(<Harness />);
  renderer.unmount();
  return result;
}

export function itemProps(message: ChatMessage, extra: Partial<Parameters<typeof ChatMessageItem>[0]> = {}): Parameters<typeof ChatMessageItem>[0] {
  return {
    activityDisclosure: disclosure(),
    message,
    conversationId: "chat-sessions",
    participants: PARTICIPANTS,
    participantStatusById: STATUSES,
    busy: false,
    onOpenThread: noop,
    onApproveMentions: noop,
    onRejectMentions: noop,
    onRespondToChoice: noop,
    onToggleReaction: noop,
    ...extra
  };
}

export function renderRow(message: ChatMessage, sessions: ChatSessionsView, opened: string[] = []): ReactTestInstance {
  let renderer: ReturnType<typeof create> | undefined;
  const open = (id: string, focus?: string): void => { opened.push(focus ? `${id}@${focus}` : id); };
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatSessionsTimelineRow
          itemProps={itemProps(message)}
          context={{ sessions, onOpenMember: open, onOpenTask: (entry) => open(entry.item.targetParticipantId, entry.item.replyMessageId ?? entry.messageId) }}
        />
      </TooltipProvider>
    );
  });
  return renderer!.root;
}

export function renderSessionsRow(message: ChatMessage, sessions: ChatSessionsView, extra: Partial<Parameters<typeof ChatMessageItem>[0]> = {}): ReactTestInstance {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatSessionsPresentationContext.Provider value>
          <ChatSessionsTimelineRow itemProps={itemProps(message, extra)} context={{ sessions, onOpenMember: noop, onOpenTask: noop }} />
        </ChatSessionsPresentationContext.Provider>
      </TooltipProvider>
    );
  });
  return renderer!.root;
}

export const hoverWhen = (root: ReactTestInstance): ReactTestInstance[] =>
  root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-message-hover-when");
