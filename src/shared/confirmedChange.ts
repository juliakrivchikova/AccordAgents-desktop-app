import type { LockedChangeAsked, PhoneConfirmation } from "./types";

/**
 * What a phone confirms when the User allows a change of locked text there
 * (lockedChange.ts), as the phone writes it, and her server and her computer
 * check it. Apart from the rest: the phone app starts with it.
 */

/** One change in it: which text, asked when, and what it becomes. */
export const lockedChangeLine = (artifactId: string, { id }: Pick<LockedChangeAsked, "id">, wordingSha256Hex: string): string =>
  `${artifactId} ${id} sha256:${wordingSha256Hex}`;

/** What the system's window confirms: WebAuthn's challenge is its SHA-256. */
export const confirmedText = (covers: readonly string[]): string => ["accord-locked-text-v1", ...covers].join("\n");

/** What the phone signs with its own key: that and the system's answer. */
export const confirmationSigningText = ({ covers, authenticatorData, clientDataJSON }: Omit<PhoneConfirmation, "signature">): string =>
  `${confirmedText(covers)}\n${authenticatorData}\n${clientDataJSON}`;
