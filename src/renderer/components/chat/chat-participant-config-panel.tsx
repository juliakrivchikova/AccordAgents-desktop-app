import { t, useLocale } from "@/renderer/lib/i18n";
import { ChatParticipantSpecRow } from "./chat-participant-inline-pickers";

// The rows live in their own files by subject (avatar, pickers, permissions);
// this module stays the one place the rest of the app imports them from.
export { ChatParticipantAvatarField } from "./chat-participant-avatar-field";
export {
  ChatParticipantInlineModelRow,
  ChatParticipantInlineSelectRow,
  ChatParticipantSpecRow
} from "./chat-participant-inline-pickers";
export {
  ChatParticipantInlineManageRolesParticipantsRow,
  ChatParticipantInlinePermissionsRow,
  ChatParticipantInlineRequestCompactionRow,
  ChatParticipantInlineRequestParticipantsRow,
  participantPermissionSummaryLabels,
  participantRequestPermissionLabel,
  rosterPermissionGrantLabels
} from "./chat-participant-permission-rows";

export function ChatParticipantInlineAutoWatchRow(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  description?: string;
}): JSX.Element {
  useLocale();
  return (
    <ChatParticipantSpecRow label={t("Auto-watch")}>
      <label className={`chat-app-tool-review-toggle ${props.disabled ? "is-disabled" : ""}`}>
        <input
          type="checkbox"
          checked={props.checked}
          disabled={props.disabled}
          onChange={(event) => props.onChange(event.currentTarget.checked)}
        />
        <span className={`chat-app-tool-review-switch ${props.checked ? "on" : ""}`} aria-hidden>
          <span />
        </span>
        <span className="chat-app-tool-review-toggle-text">
          <strong>{t(props.checked ? "On" : "Off")}</strong>
          <span>{props.description ? t(props.description) : t("Watch new chat activity.")}</span>
        </span>
      </label>
    </ChatParticipantSpecRow>
  );
}
