import { type ReactTestInstance } from "react-test-renderer";

export const NOW = "2026-11-07T16:46:00.000Z";
export const MEMBERS_INSTRUCTION = "Run the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled request-members permission for you in this chat; the user can revoke it from your member controls.";
export const PARTICIPANTS_INSTRUCTION = "Run the accord skill for exactly those selected participants and this subject. Use app_chat_request_participants for those participants only. The app has enabled request-participants permission for you in this chat; the user can revoke it from your participant controls.";

export function launch(subject: string, members = "drew, gera", wording: "members" | "participants" = "members"): string {
  return [
    "@taylor /accord",
    "",
    "Subject:",
    subject,
    "",
    `Selected accord ${wording}: ${members}.`,
    wording === "members" ? MEMBERS_INSTRUCTION : PARTICIPANTS_INSTRUCTION
  ].join("\n");
}

// What is on screen: words for screen readers only are left out.
export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.props?.className === "sr-only" ? "" : node.children.map(textOf).join("");
