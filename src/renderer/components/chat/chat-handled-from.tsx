import { SessionsMemberChip } from "../content/markdown-mentions";
import { useChatSessionsLinks } from "./chat-sessions-links";

interface ChatHandledFromProps {
  memberIds: readonly string[];
  isRunning?: boolean;
}

/** Whose message a turn of the main session handles, under its "Worked for …"
 *  (the User, 2026-12-26). Shown in the sessions view alone. */
export const ChatHandledFrom = ({ memberIds, isRunning = false }: ChatHandledFromProps): JSX.Element | null => {
  const links = useChatSessionsLinks();
  if (!links) return null;
  const members = [...links.byHandle.values()].filter((member) => memberIds.includes(member.id));
  if (members.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 py-0.5 text-ui-13 text-ui-text-3" data-testid="chat-handled-from">
      <span>{isRunning ? "Handling" : "Handled"} {members.length === 1 ? "message" : "messages"} from</span>
      {members.map((member) => <SessionsMemberChip key={member.id} member={member} openMember={links.openMember} />)}
    </div>
  );
};
