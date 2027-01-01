import { accordLaunchCardForMessage } from "./accordLaunchCard";
import { ARTIFACT_NOTE_MESSAGE_SOURCE } from "./artifacts";
import type { ChatMessage } from "./types";

/** The chat's line about what was done to a paper. `launch`: the message that
 *  started the Accord the paper is of, whose line it is filed under. */
export function paperNoteMessage(
  { id, eventId, content, createdAt }: { id: string; eventId: string; content: string; createdAt: string }, launchId?: string, launch?: Pick<ChatMessage, "role" | "content">
): ChatMessage {
  const card = launch && accordLaunchCardForMessage(launch);
  return {
    id, role: "system", content, createdAt, status: "done",
    metadata: {
      appMessageSource: ARTIFACT_NOTE_MESSAGE_SOURCE,
      artifactEventId: eventId,
      ...(launchId ? { accordLaunchMessageId: launchId } : {}),
      ...(card ? { accordLaunch: { facilitator: card.facilitator, members: card.members } } : {})
    }
  };
}
