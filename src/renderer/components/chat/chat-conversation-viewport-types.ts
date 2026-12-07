import type { ChatMessage, Conversation, ReviewProgress } from "../../../shared/types";
import type { ChatTimelineRow } from "./chat-conversation-data";
import type { ChatMessageFocusRequest } from "./chat-conversation-types";
import type { ChatThreadSummary } from "./chat-thread-data";

export type ThreadSummaryMap = Map<string, Pick<ChatThreadSummary, "replies" | "latestReplyAt">>;

export interface ChatConversationViewportProps {
  conversationId: string;
  messages: Conversation["messages"];
  topLevelMessages: ChatMessage[];
  threadSummaries: ThreadSummaryMap;
  selectedThreadRootId?: string;
  setSelectedThreadRootId: (messageId: string | undefined, focusMessageId?: string) => void;
  chatTimelineRows: ChatTimelineRow[];
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  draft?: string;
  isRunning: boolean;
  pendingApprovalCount: number;
  latestMessage?: ChatMessage;
  latestProgress?: ReviewProgress;
  relevantRunIds?: ReadonlySet<string>;
  thinkingSignature: string;
  messageFocusRequest?: ChatMessageFocusRequest;
  /** The sessions view: a loaded message that is not on the main timeline
   *  opens where it lives (its member's session); true when it did. */
  openOutsideTimeline?: (messageId: string) => boolean;
  /** The sessions view: a message shown on the main timeline that lives in a
   *  member's session (the main session's answer, a "Replied" row there): a
   *  jump to it opens that session and marks it there. */
  livesOutsideTimeline?: (messageId: string) => boolean;
  onLoadOlderMessages: () => void;
  onLoadMessagePageForMessage: (messageId: string) => Promise<boolean>;
}
