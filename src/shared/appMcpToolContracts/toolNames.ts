export const APP_ARTIFACT_ADD_FILE_TOOL = "app_paper_add_file";
export const APP_ARTIFACT_CREATE_TOOL = "app_paper_create";
export const APP_ARTIFACT_DIFF_TOOL = "app_paper_diff";
export const APP_ARTIFACT_DRAFT_LIST_TOOL = "app_paper_proposal_list";
export const APP_ARTIFACT_DRAFT_READ_TOOL = "app_paper_proposal_read";
export const APP_ARTIFACT_DRAFT_REPLACE_TOOL = "app_paper_proposal_replace";
export const APP_ARTIFACT_DRAFT_SAVE_TOOL = "app_paper_proposal_save";
export const APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL = "app_paper_proposal_set_roster";
export const APP_ARTIFACT_DRAFT_SUBMIT_TOOL = "app_paper_proposal_submit";
export const APP_ARTIFACT_DRAFT_WITHDRAW_TOOL = "app_paper_proposal_withdraw";
export const APP_ARTIFACT_LIST_TOOL = "app_paper_list";
export const APP_ARTIFACT_PUBLISH_TOOL = "app_paper_publish";
export const APP_ARTIFACT_READ_TOOL = "app_paper_read";
export const APP_ARTIFACT_READ_FILE_TOOL = "app_paper_read_file";
export const APP_ARTIFACT_RENAME_TOOL = "app_paper_rename";
export const APP_ARTIFACT_REQUEST_CHANGE_TOOL = "app_paper_request_change";
export const APP_ARTIFACT_REQUEST_SIGNATURE_TOOL = "app_paper_request_signature";
export const APP_ARTIFACT_REVISE_TOOL = "app_paper_revise";
export const APP_ARTIFACT_SET_ACCESS_TOOL = "app_paper_set_access";
export const APP_ARTIFACT_SET_ARCHIVED_TOOL = "app_paper_set_archived";
export const APP_ARTIFACT_SET_RATIONALE_TOOL = "app_paper_set_rationale";
export const APP_ARTIFACT_SET_SIGNABLE_TOOL = "app_paper_set_signable";
export const APP_ARTIFACT_SIGN_TOOL = "app_paper_sign";
export const APP_CHAT_ANSWER_APPROVAL_TOOL = "app_chat_answer_approval";
export const APP_CHAT_ASK_USER_TOOL = "app_chat_ask_user";
export const APP_CHAT_COMPACT_PARTICIPANT_TOOL = "app_chat_compact_participant";
export const APP_CHAT_DELEGATE_TASK_TOOL = "app_chat_delegate_task";
export const APP_CHAT_CHANGE_REQUEST_TOOL = "app_chat_change_request";
export const APP_CHAT_EXPORT_ATTACHMENT_TOOL = "app_chat_export_attachment";
export const APP_CHAT_GET_CONTEXT_TOOL = "app_chat_get_context";
export const APP_CHAT_GET_PARTICIPANT_ACTIVITY_TOOL = "app_chat_get_participant_activity";
export const APP_CHAT_GET_PARTICIPANT_REQUEST_STATUS_TOOL = "app_chat_get_participant_request_status";
export const APP_CHAT_GET_PARTICIPANTS_TOOL = "app_chat_get_participants";
export const APP_CHAT_LIST_ATTACHMENTS_TOOL = "app_chat_list_attachments";
export const APP_CHAT_REACT_TOOL = "app_chat_react";
export const APP_CHAT_READ_ATTACHMENT_TOOL = "app_chat_read_attachment";
export const APP_CHAT_READ_MESSAGES_TOOL = "app_chat_read_messages";
export const APP_CHAT_REQUEST_COMPACTION_TOOL = "app_chat_request_compaction";
export const APP_CHAT_REQUEST_PARTICIPANTS_TOOL = "app_chat_request_participants";
export const APP_CHAT_SEND_MESSAGE_TOOL = "app_chat_send_message";
export const APP_CHAT_SET_TITLE_TOOL = "app_chat_set_title";
export const APP_CHAT_START_ACCORD_TOOL = "app_chat_start_accord";
export const APP_CHAT_STOP_PARTICIPANT_TOOL = "app_chat_stop_participant";
/** The User's comments on files, for the member they were sent to (shared/chatComments.ts). */
export const APP_COMMENT_LIST_TOOL = "app_comment_list";
export const APP_COMMENT_DONE_TOOL = "app_comment_done";
export const APP_COMMENT_TOOL_NAMES = [APP_COMMENT_LIST_TOOL, APP_COMMENT_DONE_TOOL] as const;
export const APP_CONNECTOR_SIGN_IN_TOOL = "app_connector_sign_in";
export const APP_PARTICIPANTS_DESCRIBE_OPTIONS_TOOL = "app_participants_describe_options";
export const APP_PARTICIPANTS_REQUEST_CHANGE_TOOL = "app_participants_request_change";
export const APP_PERMISSIONS_REQUEST_CHANGE_TOOL = "app_permissions_request_change";
export const APP_ROLES_DESCRIBE_OPTIONS_TOOL = "app_roles_describe_options";
export const APP_ROLES_REQUEST_CHANGE_TOOL = "app_roles_request_change";
export const APP_ROSTER_DESCRIBE_OPTIONS_TOOL = "app_roster_describe_options";
export const APP_ROSTER_REQUEST_CHANGE_TOOL = "app_roster_request_change";
export const APP_TOOL_PERMISSION_TOOL = "app_tool_permission";

/** How long a member's permission card waits for the User (Claude Code's
 *  permission prompt): the app denies it after that, and the CLI is told to
 *  wait at least as long for the app's answer (cliAgents claudeMcpConfigJson). */
export const APP_TOOL_PERMISSION_WAIT_MS = 30 * 60_000;

export const APP_SCRIPTS_REQUEST_CHANGE_TOOL = "app_scripts_request_change";
export const APP_SCRIPTS_LIST_TOOL = "app_scripts_list";
export const APP_SCRIPTS_READ_RUNS_TOOL = "app_scripts_read_runs";
/** A member saves a value into Settings → Environment from a file its own
 *  command wrote (shared/environmentSave.ts). */
export const APP_ENVIRONMENT_SAVE_TOOL = "app_environment_save";
export const APP_TASKS_LIST_TOOL = "app_tasks_list";
export const APP_TASKS_READ_TOOL = "app_tasks_read";
export const APP_TASKS_CREATE_TOOL = "app_tasks_create";
export const APP_TASKS_UPDATE_TOOL = "app_tasks_update";
export const APP_TASKS_BOARD_TOOL = "app_tasks_board";
export const APP_TASKS_COMMENT_TOOL = "app_tasks_comment";
export const APP_TASKS_SUBSCRIBE_TOOL = "app_tasks_subscribe";
/** A member's own plan of steps on its task or part (hub/taskPlans.ts). */
export const APP_TASKS_PLAN_TOOL = "app_tasks_plan";
/** A task blocked with the cards that say what it waits for (shared/taskCards.ts). */
export const APP_TASKS_BLOCK_TOOL = "app_tasks_block";
export const APP_MEMORY_SEARCH_TOOL = "app_memory_search";
export const APP_MEMORY_READ_TOOL = "app_memory_read";
export const APP_MEMORY_WRITE_TOOL = "app_memory_write";
export const APP_MEMORY_ARCHIVE_TOOL = "app_memory_archive";
export const APP_MEMORY_TAGS_TOOL = "app_memory_tags";
/** Messages of the chats of a member's project (through the User's server,
 *  beside memory: HubMemory "chat-search"). */
export const APP_CHAT_SEARCH_TOOL = "app_chat_search";

/** Messages to members of other chats of the project, and new chats
 *  (shared/crossChat.ts). */
export const APP_CHAT_MESSAGE_MEMBER_TOOL = "app_chat_message_member";
export const APP_CHAT_CREATE_TOOL = "app_chat_create";
export const APP_CROSS_CHAT_TOOL_NAMES = [APP_CHAT_MESSAGE_MEMBER_TOOL, APP_CHAT_CREATE_TOOL] as const;

/** The chat's browser on this computer (shared/browser.ts). */
export const APP_BROWSER_SERVERS_TOOL = "app_browser_servers";
export const APP_BROWSER_TABS_TOOL = "app_browser_tabs";
export const APP_BROWSER_NAVIGATE_TOOL = "app_browser_navigate";
export const APP_BROWSER_READ_TOOL = "app_browser_read";
export const APP_BROWSER_COMPUTER_TOOL = "app_browser_computer";
export const APP_BROWSER_FILL_TOOL = "app_browser_fill";
export const APP_BROWSER_SCRIPT_TOOL = "app_browser_script";
export const APP_BROWSER_LOGS_TOOL = "app_browser_logs";
export const APP_BROWSER_RESIZE_TOOL = "app_browser_resize";
export const APP_BROWSER_UPLOAD_TOOL = "app_browser_upload";
export const APP_BROWSER_BATCH_TOOL = "app_browser_batch";

export const APP_BROWSER_TOOL_NAMES = [
  APP_BROWSER_SERVERS_TOOL,
  APP_BROWSER_TABS_TOOL,
  APP_BROWSER_NAVIGATE_TOOL,
  APP_BROWSER_READ_TOOL,
  APP_BROWSER_COMPUTER_TOOL,
  APP_BROWSER_FILL_TOOL,
  APP_BROWSER_SCRIPT_TOOL,
  APP_BROWSER_LOGS_TOOL,
  APP_BROWSER_RESIZE_TOOL,
  APP_BROWSER_UPLOAD_TOOL,
  APP_BROWSER_BATCH_TOOL
] as const;

export type AppBrowserToolName = (typeof APP_BROWSER_TOOL_NAMES)[number];

export function isAppBrowserTool(name: unknown): name is AppBrowserToolName {
  return (APP_BROWSER_TOOL_NAMES as readonly unknown[]).includes(name);
}

/** Reaching the User outside the app when something urgent happens
 *  (shared/urgentAlerts.ts). */
export const APP_URGENT_ALERT_TOOL = "app_urgent_alert";

export const APP_MEMORY_TOOL_NAMES = [
  APP_MEMORY_SEARCH_TOOL,
  APP_MEMORY_TAGS_TOOL,
  APP_MEMORY_READ_TOOL,
  APP_MEMORY_WRITE_TOOL,
  APP_MEMORY_ARCHIVE_TOOL,
  APP_CHAT_SEARCH_TOOL
] as const;

/** Tasks and their project's board, on the User's server (shared/tasks.ts). */
export const APP_TASK_TOOL_NAMES = [
  APP_TASKS_LIST_TOOL,
  APP_TASKS_READ_TOOL,
  APP_TASKS_CREATE_TOOL,
  APP_TASKS_UPDATE_TOOL,
  APP_TASKS_BOARD_TOOL,
  APP_TASKS_COMMENT_TOOL,
  APP_TASKS_SUBSCRIBE_TOOL,
  APP_TASKS_PLAN_TOOL,
  APP_TASKS_BLOCK_TOOL
] as const;

export const APP_SCRIPT_TOOL_NAMES = [
  APP_SCRIPTS_REQUEST_CHANGE_TOOL,
  APP_SCRIPTS_LIST_TOOL,
  APP_SCRIPTS_READ_RUNS_TOOL
] as const;

export const APP_ARTIFACT_TOOL_NAMES = [
  APP_ARTIFACT_LIST_TOOL,
  APP_ARTIFACT_READ_TOOL,
  APP_ARTIFACT_DIFF_TOOL,
  APP_ARTIFACT_CREATE_TOOL,
  APP_ARTIFACT_REVISE_TOOL,
  APP_ARTIFACT_REQUEST_CHANGE_TOOL,
  APP_ARTIFACT_ADD_FILE_TOOL,
  APP_ARTIFACT_READ_FILE_TOOL,
  APP_ARTIFACT_RENAME_TOOL,
  APP_ARTIFACT_SIGN_TOOL,
  APP_ARTIFACT_REQUEST_SIGNATURE_TOOL,
  APP_ARTIFACT_SET_SIGNABLE_TOOL,
  APP_ARTIFACT_SET_ACCESS_TOOL,
  APP_ARTIFACT_SET_ARCHIVED_TOOL,
  APP_ARTIFACT_SET_RATIONALE_TOOL,
  APP_ARTIFACT_DRAFT_LIST_TOOL,
  APP_ARTIFACT_DRAFT_READ_TOOL,
  APP_ARTIFACT_DRAFT_SAVE_TOOL,
  APP_ARTIFACT_DRAFT_SUBMIT_TOOL,
  APP_ARTIFACT_DRAFT_REPLACE_TOOL,
  APP_ARTIFACT_DRAFT_WITHDRAW_TOOL,
  APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL,
  APP_ARTIFACT_PUBLISH_TOOL
] as const;
