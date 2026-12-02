export const HANDLE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/** ChatParticipantSession.instructionsAccessHash after a compaction: the
 *  member's next turn says its access again (MemberSessions.accessRestateDue). */
export const INSTRUCTIONS_ACCESS_RESTATE = "restate";

export const CHAT_WARM_AGENT_IDLE_TIMEOUT_MS = 10 * 60_000;

/** How many refused answers a waiting choice keeps for the devices that sent them. */
export const CHAT_CHOICE_REFUSALS_KEPT = 5;

export const CHAT_ADMINISTRATOR_ROLE_ID = "administrator";

// Built-in role used as a safety fallback when a participant's role is missing
// (deleted/archived-and-removed/imported), so a turn never crashes on resolution.
export const GENERIC_PARTICIPANT_ROLE_ID = "generic-participant";

export const PARTICIPANT_REQUEST_STOPPED_BY_USER = "Stopped by User.";
/** A request whose member the chat's main session stopped
 *  (app_chat_stop_participant): its task goes On hold saying who. */
export const PARTICIPANT_REQUEST_STOPPED_BY_MAIN = "Stopped by the main session.";
/** A turn, wait or request the archiving of the chat stopped (the User,
 *  2026-11-28: nothing blocks archiving; it stops the chat's work as Stop all
 *  does, and what it interrupted says why). */
export const CHAT_ARCHIVED_INTERRUPTION = "Interrupted: the chat was archived.";
/** A request whose reply was cut short for a message the User sent now. */
export const PARTICIPANT_REQUEST_CUT_BY_SEND_NOW = "Interrupted before it finished: the member was sent a message to take now (by the User, or a request delivered now).";

/** A request its requester withdrew before its member started on it
 *  (app_chat_change_request), and one it withdrew to deliver it now instead,
 *  as a new request. */
export const PARTICIPANT_REQUEST_WITHDRAWN = "Withdrawn by its requester before the member started on it.";
export const PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW = "Withdrawn by its requester to be delivered now instead, as a new request.";

/** Why a request the app lost track of (a restart, a run gone) ended. */
export const PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION = "Request was interrupted before completion.";

export const CHAT_CONTEXT_READ_DEFAULT_LIMIT = 50;
export const CHAT_IMAGE_MAX_ATTACHMENTS = 5;
export const CHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
