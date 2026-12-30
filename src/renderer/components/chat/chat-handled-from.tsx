import { t, useLocale } from "@/renderer/lib/i18n";
import { SessionsMemberChip } from "../content/markdown-mentions";
import { useChatSessionsLinks } from "./chat-sessions-links";

interface ChatHandledFromProps {
  memberIds: readonly string[];
  isRunning?: boolean;
}

/** Whose message a turn of the main session handles, under its "Worked for …"
 *  (the User, 2026-12-26). Shown in the sessions view alone. */
export const ChatHandledFrom = ({ memberIds, isRunning = false }: ChatHandledFromProps): JSX.Element | null => {
  useLocale();
  const links = useChatSessionsLinks();
  if (!links) return null;
  const members = [...links.byHandle.values()].filter((member) => memberIds.includes(member.id));
  if (members.length === 0) return null;
  const lead = isRunning
    ? t(members.length === 1 ? "Handling message from" : "Handling messages from")
    : t(members.length === 1 ? "Handled message from" : "Handled messages from");
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 py-0.5 text-ui-13 text-ui-text-3" data-testid="chat-handled-from">
      <span>{lead}</span>
      {members.map((member) => <SessionsMemberChip key={member.id} member={member} openMember={links.openMember} />)}
    </div>
  );
};
