/**
 * What moves to another server besides the chats and members' notes: the
 * task board, the urgent-alert settings and the key for search by meaning
 * (the User, 2026-12-22: they stayed on the server she left). The computer
 * that set up the server keeps a copy of each and puts it on a server it
 * links to for the first time, where that server has none of it.
 */

/** A row of a task table as the server keeps it (column name → value). */
export type TaskCopyRow = Record<string, string | number | null>;

/** A task with everything under it. */
export interface TaskCopy {
  row: TaskCopyRow;
  comments: TaskCopyRow[];
  subscriptions: TaskCopyRow[];
}

/** A page of the owner's `export` of tasks, in the order of changes. */
export interface TaskExportValue {
  tasks: Array<TaskCopy & { changeSeq: number }>;
  /** Boards changed in this page's span of changes. */
  boards: TaskCopyRow[];
  /** Tasks deleted in it. */
  deleted: string[];
  head: number;
  /** Where the next page starts; absent on the last. */
  next?: number;
}

/** What one `import` put on the server (the rest was there already). */
export interface TaskImportValue {
  tasks: number;
  comments: number;
  subscriptions: number;
  boards: number;
}

/** Rows a task table copies, in the order the server keeps them. Change
 *  places and retry keys are the server's own and stay behind. */
export const TASK_COPY_COLUMNS = [
  "id", "project", "title", "type", "priority", "column_id", "column_at", "column_seq", "moved_by", "fields_json", "conversation_id",
  "assignee_id", "assignee_handle", "links_json", "plan_json", "live_json", "version", "created_at", "updated_at", "created_by",
  "updated_by", "history_json", "notes", "search_text", "column_note", "column_note_at", "moved_in", "members_json", "checklist_json", "cards_json", "papers_json", "files_json"
] as const;
export const TASK_BOARD_COPY_COLUMNS = ["project", "board_json", "version", "updated_at", "updated_by"] as const;
export const TASK_COMMENT_COPY_COLUMNS = [
  "id", "task_id", "project", "seq", "at", "by", "conversation_id", "participant_id", "chat_title", "body", "reply_to", "chain",
  "deliveries_json", "quiet", "files_json"
] as const;
export const TASK_SUBSCRIPTION_COPY_COLUMNS = ["task_id", "conversation_id", "participant_id", "handle", "at", "by", "events_json"] as const;

/** One request of `import` stays under the server's limit for small bodies. */
export const SERVER_COPY_PAGE_BYTES = 180 * 1024;

/** Urgent-alert settings as they move: the bot and her chat, the Twilio
 *  account and numbers, the wait. What belongs to one server (its public
 *  address, a test under way, errors it saw) stays behind. */
export interface AlertSettingsCopy {
  telegram?: {
    token: string;
    botUsername: string;
    chatId?: number;
    chatName?: string;
    connected: boolean;
    offset?: number;
    lastTest?: { at: string; gotIt: boolean };
  };
  phone?: {
    accountSid: string;
    authToken: string;
    from: string;
    to: string;
    trial: boolean;
    accountName?: string;
  };
  waitMinutes?: number;
}

/** What a server took of a carried copy: only what it had none of. */
export interface AlertSettingsCarried {
  telegram: boolean;
  phone: boolean;
  waitMinutes: boolean;
}

/** The key for search by meaning as it moves. */
export interface SearchKeyCopy {
  openAiKey: string;
  keySetAt?: string;
}
