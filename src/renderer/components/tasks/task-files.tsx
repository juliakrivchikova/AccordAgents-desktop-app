import { useContext } from "react";

import { TASK_FILES_CHAT } from "../../../shared/tasks";
import type { Attached } from "../../../shared/types";
import { AttachedToAnswer } from "../chat/attached-to-answer";
import { ChatFiles } from "../files/chat-files";
import { AttachmentPanelContext } from "../files/file-panel-context";

/** What the User attached to a task's description or to a comment under it, as under a message. */
export const TaskFiles = ({ attached }: { attached: Attached | undefined }): JSX.Element | null => {
  const { defaultFileOpenAction } = useContext(AttachmentPanelContext);
  return attached ? (
    <ChatFiles conversationId={TASK_FILES_CHAT} participants={[]} repoFileOpenAction={defaultFileOpenAction}>
      <AttachedToAnswer attached={attached} conversationId={TASK_FILES_CHAT} />
    </ChatFiles>
  ) : null;
};
