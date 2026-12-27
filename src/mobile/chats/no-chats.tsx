import { ChatsIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useNav } from "../app/nav";
import type { ChatList } from "../data/server";
import { Button } from "../kit/button";
import { useNow } from "../kit/now";
import { Empty, Loading } from "../kit/status";
import { isUnreached, type Failure } from "../protocol/failures";

const LATE_AFTER_S = 60;

interface NoChatsProps {
  list: ChatList;
  /** Why the last read of it failed. */
  failure: Failure | undefined;
  onRetry: () => void;
}

/** The very first read of the list: how long it takes already, why it failed, and what she can do about it. */
const FirstLoad = ({ failure, onRetry }: Omit<NoChatsProps, "list">): JSX.Element => {
  const [since] = useState(Date.now);
  const seconds = Math.max(0, Math.floor((useNow(1_000) - since) / 1_000));
  const isRefused = failure !== undefined && !isUnreached(failure);
  // A server that is not reached is asked again by itself: for a while that is only a longer wait.
  if (!isRefused && seconds < LATE_AFTER_S) {
    // Read aloud once, not at every second.
    return <Loading label={<>Loading your chats<span aria-hidden className="shrink-0 tabular-nums">{seconds}s</span></>} />;
  }
  const why = failure?.reason ?? `Nothing has come for ${Math.floor(seconds / 60)}m.`;
  return (
    <Empty
      icon={WarningCircleIcon}
      title={isRefused ? "Your chats have not loaded" : "Still waiting for your chats"}
      note={isRefused ? why : `${why} Check your connection, then pull down to refresh.`}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
};

/** What stands where the chats would be. */
export const NoChats = ({ list, failure, onRetry }: NoChatsProps): JSX.Element => {
  const nav = useNav();
  return list.chats
    ? <Empty icon={ChatsIcon} title="No chats yet" note="Start a conversation here or on your computer." action={<Button onClick={() => nav.go({ kind: "new-chat" })}>New chat</Button>} />
    : <FirstLoad failure={failure} onRetry={onRetry} />;
};
