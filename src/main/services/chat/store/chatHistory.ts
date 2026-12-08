import { mkdir, writeFile } from "node:fs/promises";
import { userDataPath } from "../../../platform";
import { refuseWhenDataGone } from "../../databaseFileGuard";
import type { Conversation } from "../../../../shared/types";
import { conversationForMembers } from "../members/identity";
import { historyMarkdown } from "./historyText";
import { chatFolderPath, chatHistoryFiles } from "./chatFolder";

/** The chat's history as files its members can read. */
export class ChatHistory {
  async ensureHistoryFiles(conversation: Conversation): Promise<string> {
    const dir = chatFolderPath(userDataPath(), conversation.id);
    const files = chatHistoryFiles(dir);
    await refuseWhenDataGone(dir);
    await mkdir(dir, { recursive: true });
    const markdown = historyMarkdown(conversation);
    await Promise.all([
      writeFile(files.markdownPath, markdown, "utf8"),
      // The members' copy: a turn-finished note points back at a reply that
      // is here in full, as in history.md and the read tool.
      writeFile(files.jsonPath, `${JSON.stringify(conversationForMembers(conversation), null, 2)}\n`, "utf8")
    ]);
    return dir;
  }
}
