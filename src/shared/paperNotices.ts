import { URGENT_ALERT_SERVER_WRITER } from "./urgentAlerts";

/**
 * What the User's server writes into a chat for a member when the User
 * unlocked text of a paper that the member asked to change, or changed it
 * herself: its request went with that (ChatMessage metadata `paperNotice`, written only by the
 * server, never shown). The message starts the member, or joins its running
 * turn: it edits the open text itself, and asks anew for what is still locked.
 */
export interface PaperNotice {
  kind: "request-gone";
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
