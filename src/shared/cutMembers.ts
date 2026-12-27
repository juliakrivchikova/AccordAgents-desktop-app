import type { ChatProviderKind } from "./types";

/** What happens at the app's start to members its last end cut while they
 *  worked (Settings → General → Agents after a restart). */
export type AgentsAfterRestart = "ask" | "always" | "never";

export function normalizeAgentsAfterRestart(value: unknown): AgentsAfterRestart {
  return value === "always" || value === "never" ? value : "ask";
}

/** A member whose work the app's last end cut, as the User is asked about it. */
export interface CutMember {
  conversationId: string;
  participantId: string;
  kind: ChatProviderKind;
  /** The member's name in its chat's view; none for the main session of a
   *  chat in the sessions view, which is named by its chat. */
  name?: string;
  chatTitle: string;
}
