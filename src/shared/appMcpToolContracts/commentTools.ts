import { APP_COMMENT_DONE_TOOL, APP_COMMENT_LIST_TOOL } from "./toolNames";
import { READ_ONLY, type AppMcpToolContract } from "./types";

/** The User's comments on files, changes and artifacts. */
export const COMMENT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_COMMENT_LIST_TOOL,
    policyOrder: 67,
    effect: "app-managed",
    desktop: {
      "title": "List Comments",
      "description": "List User's comments that were sent to you in this chat and are still open: each with its id, what it is on (a file's path, or an artifact's id and the version it was written on), the text it is on as it was then (quote; in an artifact, the words between [[ and ]]) and her words (comment). A comment comes to you in her message; use this to find the open ones again, for example after a compaction or a restart. This is read-only.",
      "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} },
      "annotations": READ_ONLY
    }
  },
  {
    name: APP_COMMENT_DONE_TOOL,
    policyOrder: 68,
    effect: "app-managed",
    desktop: {
      "title": "Mark Comments Done",
      "description": "Take User's comments off their places once you have dealt with them: you made the change a comment asks for, or answered its question in your reply. Until then User sees each one on its file or artifact as sent to you. Pass the ids of all that are done; leave out a comment you have not dealt with, or one that waits for her answer. Returns the ids still open.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "ids": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "The comments' ids, as her message or app_comment_list gives them." }
        },
        "required": ["ids"]
      },
      "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false }
    }
  }
];
