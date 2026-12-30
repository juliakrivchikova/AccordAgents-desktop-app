import { SwapIcon } from "@phosphor-icons/react";
import { t, useLocale, appSentence } from "@/renderer/lib/i18n";
import type { ChatMessage } from "../../../shared/types";
import { useSessionsViewText } from "./chat-sessions-links";

/** The line a member's provider switch leaves (members/providerSwitch.ts):
 *  muted, like the Stop of a member, nothing to press; in the sessions view
 *  without handles, in that member's session. */
export function ChatProviderSwitchLine(props: { message: Pick<ChatMessage, "id" | "content"> }): JSX.Element {
  useLocale();
  const appText = useSessionsViewText();
  return (
    <div data-message-id={props.message.id} className="chat-provider-switch-line">
      <SwapIcon size={14} aria-hidden="true" />
      <span>{appText(t(appSentence(props.message.content)))}</span>
    </div>
  );
}
