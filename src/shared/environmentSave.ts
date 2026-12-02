/**
 * A member saving a value into Settings → Environment (app_environment_save)
 * without the value passing through its model: its own command writes the
 * value into a file, and the app reads that file where the member runs and
 * saves it (the User, 2026-12-01). A new variable is saved at once while her
 * switch lets the member (Settings → General → Save environment variables
 * without asking, the User, 2026-12-02), on a card otherwise; replacing one
 * that exists, or a name that changes how programs start or which account
 * they use (agentEnvironmentNameChangesHowProgramsStart), always waits for
 * her on a card that shows the name, never the value. The value is read again when she approves:
 * nothing holds it meanwhile.
 */
/** Where a name stands in Settings → Environment when a member saves it:
 * - `absent`: not listed, a new variable (saved at once only while the
 *   User's switch lets the member);
 * - `listed`: listed and switched on;
 * - `switched-off`: listed but off until a new value is saved (switched
 *   off before the page's switch was removed);
 * - `deleted`: the User deleted the variable this computer sets, so members
 *   do not get it.
 * Only `absent` can be saved at once: the others change what she set, so
 * they always wait for her card. */
export type EnvironmentNameState = "absent" | "listed" | "switched-off" | "deleted";

/** What a member's save came to: saved or replaced, or, with no approval to
 *  replace, nothing saved, with where the name stands: listed, switched off
 *  or deleted, or `absent` when the User's switch for saving without asking
 *  is off on the computer that keeps Settings → Environment (turned off
 *  after the member's host read it). The member's host asks on a card. */
export type EnvironmentSaveResult = "saved" | "replaced" | EnvironmentNameState;

const NAME_STATES: ReadonlySet<string> = new Set<EnvironmentNameState>(["absent", "listed", "switched-off", "deleted"]);

export function isEnvironmentNameState(value: unknown): value is EnvironmentNameState {
  return typeof value === "string" && NAME_STATES.has(value);
}

export function isEnvironmentSaveResult(value: unknown): value is EnvironmentSaveResult {
  return value === "saved" || value === "replaced" || isEnvironmentNameState(value);
}

export interface ChatEnvironmentSaveRequest {
  kind: "environment-save";
  /** The variable's name as Settings → Environment shows it. */
  name: string;
  /** The file the value is read from, as the member named it, resolved on
   *  the host where the member runs. Never the value. */
  fromFile: string;
  /** Delete the file once its value is saved. */
  deleteFile?: boolean;
  /** Where the name stood in Settings → Environment when it was asked. */
  state: EnvironmentNameState;
  /** The name changes how programs start or which account or backend they
   *  use (PATH, NODE_OPTIONS, DYLD_*, ANTHROPIC_*, AWS_*...). */
  changesHowProgramsStart: boolean;
  reason?: string;
}

export function isChatEnvironmentSaveRequest(value: unknown): value is ChatEnvironmentSaveRequest {
  const candidate = value as Partial<ChatEnvironmentSaveRequest> | undefined;
  return Boolean(
    candidate &&
    typeof candidate === "object" &&
    candidate.kind === "environment-save" &&
    typeof candidate.name === "string" &&
    typeof candidate.fromFile === "string" &&
    isEnvironmentNameState(candidate.state) &&
    typeof candidate.changesHowProgramsStart === "boolean"
  );
}

/** The card's question and the chat's line, in one place for the desktop,
 *  the phone (which shows the summary) and the members. */
export function environmentSaveSummary(request: Pick<ChatEnvironmentSaveRequest, "name" | "state" | "changesHowProgramsStart">): string {
  const what = request.state === "listed" ? `Replace ${request.name} in Settings → Environment with a new value`
    : request.state === "switched-off" ? `Replace ${request.name} in Settings → Environment with a new value; it is off now, and the new value switches it on`
      : request.state === "deleted" ? `Save ${request.name} to Settings → Environment again; it was deleted there`
        : `Save ${request.name} to Settings → Environment`;
  return request.changesHowProgramsStart
    ? `${what}. ${request.name} changes how programs start or which account they use, so it is asked first; the value is not shown`
    : `${what}; the value is not shown`;
}

/** The card replaces a variable Settings → Environment lists. */
export function environmentSaveReplaces(request: Pick<ChatEnvironmentSaveRequest, "state">): boolean {
  return request.state === "listed" || request.state === "switched-off";
}

export const ENVIRONMENT_SAVE_CARD_TITLE = "Settings → Environment";
