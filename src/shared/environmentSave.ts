/**
 * A member saving a value into Settings → Environment (app_environment_save)
 * without the value passing through its model: its own command writes the
 * value into a file, and the app reads that file where the member runs and
 * saves it (the User, 2026-12-01). A new variable is saved at once; replacing
 * one that exists, or a name that changes how programs start
 * (agentEnvironmentNameChangesHowProgramsStart), waits for her on a card that
 * shows the name, never the value. The value is read again when she approves:
 * nothing holds it meanwhile.
 */
export interface ChatEnvironmentSaveRequest {
  kind: "environment-save";
  /** The variable's name as Settings → Environment shows it. */
  name: string;
  /** The file the value is read from, as the member named it, resolved on
   *  the host where the member runs. Never the value. */
  fromFile: string;
  /** Delete the file once its value is saved. */
  deleteFile?: boolean;
  /** Settings → Environment had a variable of this name when it was asked. */
  replaces: boolean;
  /** The name changes how programs start (PATH, NODE_OPTIONS, DYLD_*...). */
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
    typeof candidate.replaces === "boolean" &&
    typeof candidate.changesHowProgramsStart === "boolean"
  );
}

/** The card's question and the chat's line, in one place for the desktop,
 *  the phone (which shows the summary) and the members. */
export function environmentSaveSummary(request: Pick<ChatEnvironmentSaveRequest, "name" | "replaces" | "changesHowProgramsStart">): string {
  const what = request.replaces
    ? `Replace ${request.name} in Settings → Environment with a new value`
    : `Save ${request.name} to Settings → Environment`;
  return request.changesHowProgramsStart
    ? `${what}. ${request.name} changes how programs start, so it is asked first; the value is not shown`
    : `${what}; the value is not shown`;
}

export const ENVIRONMENT_SAVE_CARD_TITLE = "Settings → Environment";
