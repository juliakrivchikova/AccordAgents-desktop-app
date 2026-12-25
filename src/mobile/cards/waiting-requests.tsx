import type { Chat } from "../protocol/chats";

interface WaitingRequestsProps {
  /** None on New chat: only the machines that ask to be started. */
  chat?: Chat;
  /** Only what this member asks, in its own session. */
  memberId?: string;
}

/** What waits for her in this chat: one line above the composer, and the sheet it opens. Nothing while nothing waits. */
export const WaitingRequests = (_props: WaitingRequestsProps): JSX.Element | null => null;
