import type { AgentsAfterRestart } from "../../shared/cutMembers";
import { CliImportDialog } from "../components/cli-import/cli-import-dialog";
import { CutMembersDialog } from "../components/chat/cut-members-dialog";

interface AppDialogsProps {
  onOpenConversation: (conversationId: string) => void;
  rememberAgentsAfterRestart: (choice: AgentsAfterRestart) => Promise<void>;
}

/** Dialogs that open over any screen by themselves or from the menu. */
export const AppDialogs = ({ onOpenConversation, rememberAgentsAfterRestart }: AppDialogsProps): JSX.Element => (
  <>
    <CliImportDialog onOpenConversation={onOpenConversation} />
    <CutMembersDialog onRemember={rememberAgentsAfterRestart} />
  </>
);
