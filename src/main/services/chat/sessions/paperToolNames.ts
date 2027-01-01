import type { ChatParticipantSession } from "../../../../shared/types";

/** For a session that goes on from the conversation of `source`: the names of the paper tools it knows are the ones that conversation has. */
export const paperToolNamesOf = (source: object | undefined): Pick<ChatParticipantSession, "paperToolNames"> =>
  ({ paperToolNames: (source as Partial<ChatParticipantSession> | undefined)?.paperToolNames === true ? true : undefined });
