export { MEMBER_HANDLE_PATTERN as HANDLE_PATTERN } from "../../../shared/taskDelegationInput";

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

/** A request the User took back (its ×) while it waited: its member was not
 *  stopped, and goes on with what it does. */
export const PARTICIPANT_REQUEST_TAKEN_BACK = "Taken back by User before the member started on it. The member was not stopped.";
/** A turn, wait or request the archiving of the chat stopped (the User,
 *  2026-11-28: nothing blocks archiving; it stops the chat's work as Stop all
 *  does, and what it interrupted says why). */
export const CHAT_ARCHIVED_INTERRUPTION = "Interrupted: the chat was archived.";
/** A request whose reply was cut short for a message the User sent now. */
export const PARTICIPANT_REQUEST_CUT_BY_SEND_NOW = "Interrupted before it finished: the member was sent a message to take now (by the User, or a request delivered now).";

export { PARTICIPANT_REQUEST_WITHDRAWN, PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW } from "../../../shared/waitingMessages";

/** Why a request the app lost track of (a restart, a run gone) ended. */
export const PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION = "Request was interrupted before completion.";

export const CHAT_CONTEXT_READ_DEFAULT_LIMIT = 50;
export {
  CHAT_ATTACHMENTS_MAX_TOTAL_BYTES,
  CHAT_FILE_MAX_ATTACHMENTS,
  CHAT_FILE_MAX_BYTES,
  CHAT_IMAGE_MAX_BYTES
} from "../../../shared/chatAttachments";
