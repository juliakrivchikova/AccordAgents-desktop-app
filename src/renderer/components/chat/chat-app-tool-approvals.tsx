import type { ReactNode } from "react";

import type {
  ChatAppToolApproval,
  ChatParticipant,
  ChatParticipantConfig,
  CliProviderHost,
  ChatRoleConfig
} from "../../../shared/types";
import type { RespondToChatAppToolApproval } from "../../app/chat-action-types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { ChatAppToolApprovalCard } from "./chat-app-tool-approval-card";

export function ChatAppToolApprovalList(props: {
  approvals: ChatAppToolApproval[];
  participants: ChatParticipant[];
  savedParticipants: ChatParticipantConfig[];
  cliProviderHosts?: CliProviderHost[];
  roles: ChatRoleConfig[];
  submittingIds: ReadonlySet<string>;
  embedded?: boolean;
  /** One more button at the end of each card's own row of buttons (the task box's Open in chat). */
  footerAction?: ReactNode;
  onRespond: RespondToChatAppToolApproval;
}): JSX.Element {
  useLocale();
  return (
    <div className="chat-app-tool-approval-list" aria-label={t("Pending app tool approvals")}>
      {props.approvals.map((approval) => (
        <ChatAppToolApprovalCard
          approval={approval}
          participants={props.participants}
          savedParticipants={props.savedParticipants}
          cliProviderHosts={props.cliProviderHosts}
          roles={props.roles}
          submitting={props.submittingIds.has(approval.id)}
          embedded={props.embedded}
          footerAction={props.footerAction}
          onRespond={props.onRespond}
          key={approval.id}
        />
      ))}
    </div>
  );
}
