import type { PaperNews } from "./types";
import { URGENT_ALERT_SERVER_WRITER } from "./urgentAlerts";

/**
 * What the User's server writes into a chat for a member when she did
 * something to a paper that the member has to know at once: signed it,
 * published it, decided about its change or its request (ChatMessage metadata
 * `paperNotice`, written only by the server, never shown). The message starts
 * the member, or joins its running turn.
 */
export interface PaperNotice {
  /** `request-gone`: she unlocked text it had asked to change, or changed it herself, and the request went with that. */
  kind: "request-gone" | PaperNews["kind"];
  /** The member it is for. */
  participantId: string;
  artifactId: string;
}

/** Such a notice, only as the server wrote it (storedMessage strips one a device made). */
export function paperNoticeOf(message: { role?: string; metadata?: { serverWriter?: unknown; paperNotice?: unknown } }): PaperNotice | undefined {
  if (message.role !== "system" || message.metadata?.serverWriter !== URGENT_ALERT_SERVER_WRITER) return undefined;
  const notice = message.metadata.paperNotice as PaperNotice | undefined;
  return notice && typeof notice === "object" && typeof notice.participantId === "string" && typeof notice.artifactId === "string" ? notice : undefined;
}
