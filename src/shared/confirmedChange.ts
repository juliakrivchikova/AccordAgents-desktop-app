import type { LockedChangeAsked, PhoneConfirmation } from "./types";

/**
 * What a phone confirms when the User allows a change of locked text there
 * (lockedChange.ts), as the phone writes it, and her server and her computer
 * check it. Apart from the rest: the phone app starts with it.
 */

/** The words of a change: what comes, with the piece of the text it takes the place of when it is not all of it. */
export const confirmedWords = ({ from, to }: Pick<LockedChangeAsked, "from" | "to">): string => (from === undefined ? to : JSON.stringify([from, to]));

/** One change in it: which text, asked when, whether it is of a piece or of all of it, and its words (confirmedWords). */
export const lockedChangeLine = (artifactId: string, { id, from }: Pick<LockedChangeAsked, "id" | "from">, wordingSha256Hex: string): string =>
  `${artifactId} ${id} ${from === undefined ? "" : "piece-"}sha256:${wordingSha256Hex}`;

/** What the system's window confirms: WebAuthn's challenge is its SHA-256. */
export const confirmedText = (covers: readonly string[]): string => ["accord-locked-text-v1", ...covers].join("\n");

/** What the phone signs with its own key: that and the system's answer. */
export const confirmationSigningText = ({ covers, authenticatorData, clientDataJSON }: Omit<PhoneConfirmation, "signature">): string =>
  `${confirmedText(covers)}\n${authenticatorData}\n${clientDataJSON}`;
