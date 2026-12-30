import { StopCircleIcon } from "@phosphor-icons/react";
import { t, useLocale, appSentence } from "@/renderer/lib/i18n";
import type { ChatMessage } from "../../../shared/types";
import { useSessionsViewText } from "./chat-sessions-links";

/** The line the chat's main session leaves when it stopped or killed a
 *  member (app_chat_stop_participant; the User, 2026-11-30), on the desktop
 *  as on the phone: muted, like the compaction line, nothing to press. */
export function ChatMemberStopLine(props: { message: Pick<ChatMessage, "id" | "content" | "metadata"> }): JSX.Element {
  useLocale();
  const appText = useSessionsViewText();
  const outcome = props.message.metadata?.memberStop?.outcome ?? "stopped";
  return (
    <div data-message-id={props.message.id} className={`chat-member-stop-line is-${outcome}`}>
      <StopCircleIcon size={14} aria-hidden="true" />
      <span>{appText(t(appSentence(props.message.content)))}</span>
    </div>
  );
}
