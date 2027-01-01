import { useState } from "react";
import { XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/renderer/lib/i18n";
import { chatMessageAddressees } from "../../../shared/mainSession";
import { runningReplyOf, waitingMessages, type WaitingMessage } from "../../../shared/waitingMessages";
import type { ChatMessage } from "../../../shared/types";
import { IconButton } from "../primitives";
import type { ChatComposerSendNow } from "./chat-composer";

/** What can be done for one member that has not taken a message yet. */
export interface ChatWaitingLine {
  /** The run the message waits as: taking it back stops it. */
  runId: string;
  /** The member's reply being written now, which Send now cuts short. */
  behindRunId?: string;
  /** Who has not taken it, said only when the message went to several
   *  members: the member's title, "" for the main session (named by nothing). */
  notTakenBy?: string;
}

interface ChatWaitingMessageActionsProps extends ChatWaitingLine {
  /** Absent for a message that cannot be taken back (publishesPaper). */
  onTakeBack?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
}

/** Under a message of the User's its member has not taken yet, as the CLI's
 *  own line under a waiting message (the User, 2026-11-25): send it now, as
 *  the CLI's send-now (the member takes it at once, and its reply so far is
 *  not stopped), or take it back. Left alone, the member takes it itself. */
export const ChatWaitingMessageActions = ({ runId, behindRunId, notTakenBy, onTakeBack, onSendNow }: ChatWaitingMessageActionsProps): JSX.Element => {
  useLocale();
  // The run the last press acted on: what waits behind another reply later
  // can be sent now again.
  const [pressedRunId, setPressedRunId] = useState<string>();
  const pressed = pressedRunId !== undefined && (pressedRunId === runId || pressedRunId === behindRunId);
  const act = (actedRunId: string, action: () => void): void => {
    setPressedRunId(actedRunId);
    action();
  };
  const notTakenText = notTakenBy ? t("Not taken yet by {name}", { name: notTakenBy }) : t("Not taken yet");
  return (
    <div className="chat-waiting-message" data-testid="chat-waiting-message">
      {notTakenBy !== undefined && (
        <span className="chat-waiting-who" data-testid="chat-waiting-who" title={notTakenBy ? notTakenText : undefined}>
          {notTakenText}
        </span>
      )}
      {behindRunId && onSendNow && (
        <Button
          variant="ghost"
          size="xs"
          className="text-ui-text-2"
          disabled={pressed}
          data-testid="chat-waiting-send-now"
          onClick={() => act(behindRunId, () => onSendNow(behindRunId, runId))}
        >
          {t("Send now")}
        </Button>
      )}
      {onTakeBack && (
        <IconButton
          size="xs"
          icon={XIcon}
          label={t("Take this message back")}
          tooltip={t("Take back")}
          disabled={pressed}
          data-testid="chat-waiting-take-back"
          onClick={() => act(runId, () => onTakeBack(runId))}
        />
      )}
    </div>
  );
};

/** The lines under each waiting message: one for every member that has not
 *  taken it yet, saying who when the message went to several members or
 *  several wait (the User via @main, 2026-12-13). */
export function chatWaitingLines(
  waiting: ReadonlyMap<string, readonly WaitingMessage[]>,
  messageOf: (messageId: string) => Pick<ChatMessage, "metadata"> | undefined,
  titleOf: (participantId: string) => string,
  mainId?: string
): ReadonlyMap<string, readonly ChatWaitingLine[]> {
  const lines = new Map<string, readonly ChatWaitingLine[]>();
  for (const [messageId, members] of waiting) {
    const message = messageOf(messageId);
    const several = members.length > 1 || (message !== undefined && chatMessageAddressees(message).length > 1);
    lines.set(messageId, members.map((member) => ({
      runId: member.runId,
      ...(member.behind ? { behindRunId: member.behind.runId } : {}),
      ...(several ? { notTakenBy: member.participantId === mainId ? "" : titleOf(member.participantId) } : {})
    })));
  }
  return lines;
}

/** The composer's "send now" for one member (ChatComposerSendNow): while it
 *  writes a reply, and whether a message already waits behind it. */
export function composerSendNow(
  messages: readonly ChatMessage[],
  participantId: string | undefined,
  onSendNow: ((runId: string, waitingRunId?: string) => void) | undefined
): ChatComposerSendNow | undefined {
  const runId = participantId && onSendNow ? runningReplyOf(messages, participantId)?.metadata?.runId : undefined;
  if (!participantId || !runId || !onSendNow) return undefined;
  return {
    runId,
    waiting: waitingMessages(messages, participantId).size > 0,
    onSendNow: () => onSendNow(runId)
  };
}
