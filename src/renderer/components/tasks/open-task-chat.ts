import { toast } from "sonner";

import { CHAT_NOT_HERE, type TaskChatTarget } from "../../../shared/tasks";
import { artifactErrorText } from "../artifacts/artifact-error-banner";
import { leaveByLink } from "../chat/chat-reading-place";

/** A link to a chat, or to a place in one: it opens in the main window, unless this computer does not have it. */
export async function openTaskChat(target: TaskChatTarget): Promise<void> {
  leaveByLink(target.conversationId);
  if (!await window.consensus.openTaskChat(target)) toast.error(artifactErrorText({ code: "not_found", message: CHAT_NOT_HERE }));
}
