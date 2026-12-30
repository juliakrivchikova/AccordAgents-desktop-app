import { ChatsCircleIcon } from "@phosphor-icons/react";

import type { ChatAppToolApproval, ChatPendingNewChat } from "../../../shared/types";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { ChatUsedApprovalLine } from "./chat-used-card-row";

/** The chat a main session asks to start: its title and the first message
 *  its main session gets, above the chips that say what it runs on. */
export const ChatAppToolNewChatBrief = (props: { newChat: ChatPendingNewChat }): JSX.Element => (
  <div className="chat-app-tool-new-chat" data-testid="chat-app-tool-new-chat">
    <strong>{props.newChat.title}</strong>
    <div className="chat-app-tool-new-chat-text"><MarkdownText content={props.newChat.text} /></div>
  </div>
);

/** That card once used. Whether the chat was then started, its main session
 *  is told (CrossChat.startApproved), as the app's line in the chat says. */
export const ChatAppToolNewChatResult = (props: { approval: ChatAppToolApproval }): JSX.Element => {
  useLocale();
  const { status, error } = props.approval;
  const approved = status === "approved" || status === "auto-applied";
  const ended = t(approved ? "Approved" : status === "denied" && !error ? "Declined" : "Not applied");
  return (
    <ChatUsedApprovalLine
      approval={props.approval}
      kind={t("New chat")}
      icon={ChatsCircleIcon}
      preview={props.approval.summary}
      ended={ended}
      detail={approved ? undefined : error ? t("No chat was started: {error}", { error: tMessage(error) }) : t("No chat was started.")}
    />
  );
};
