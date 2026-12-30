import { createContext, useContext } from "react";
import { GitForkIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatMessage } from "../../../shared/types";
import { IconButton } from "../primitives";
import type { MessageForkCheck } from "./use-fork-to-new-chat";

/** Fork from here (src/shared/forkToNewChat.ts forkFromMessagePoint): Fork to
 *  new chat cut at one message, offered under it in both views. */
export interface ChatMessageFork {
  /** Whether it is offered under this message of the open chat, and why it
   *  cannot be chosen now; undefined where it is not offered. */
  check: (message: ChatMessage) => MessageForkCheck | undefined;
  fork: (message: ChatMessage, check: MessageForkCheck) => void;
}

/** Stable for the open chat's life (it reads the app when asked), so a
 *  message's row is not drawn again for it. */
export const ChatMessageForkContext = createContext<ChatMessageFork | undefined>(undefined);

export const FORK_FROM_HERE_LABEL = "Fork from here";
const FORK_FROM_HERE_USER = "Fork from here: a new chat with everything before this message. The message waits in its composer.";
const FORK_FROM_HERE_REPLY = "Fork from here: a new chat with everything up to this reply.";

/** Fork from here under a message, beside Copy: disabled with why when it
 *  cannot be done now. */
export function ChatMessageForkButton({ message }: { message: ChatMessage }): JSX.Element | null {
  useLocale();
  const fork = useContext(ChatMessageForkContext);
  const check = fork?.check(message);
  if (!fork || !check) return null;
  const label = t(FORK_FROM_HERE_LABEL);
  const tooltip = check.reason
    ? t("{label}. {reason}", { label, reason: t(check.reason) })
    : t(check.kind === "user" ? FORK_FROM_HERE_USER : FORK_FROM_HERE_REPLY);
  return (
    <IconButton
      size="xs"
      icon={GitForkIcon}
      label={label}
      tooltip={tooltip}
      disabled={Boolean(check.reason)}
      data-testid="message-fork"
      onClick={() => fork.fork(message, check)}
    />
  );
}
