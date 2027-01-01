import { createHash } from "node:crypto";
import { confirmationSigningText, confirmedText, confirmedWords, lockedChangeLine } from "../../shared/confirmedChange";
import type { LockedChangeAsked, PhoneConfirmation } from "../../shared/types";
import { sha256Hex, verifyHubText } from "./hubAuth";

/** Bits of WebAuthn's authenticator data: someone was there, and the system knew them (a face, a finger, the passcode). */
const [USER_PRESENT, USER_VERIFIED] = [0x01, 0x04];

const sha256 = (data: string): Buffer => createHash("sha256").update(data, "utf8").digest();

/**
 * Whether a phone of the User's made sure it was she who allowed this change
 * of locked text: its system's window (WebAuthn, the user verified) answered
 * for these very words, and the phone signed that answer with its own key,
 * the one it was paired with (`publicKeyDerBase64`). Nothing else on the way
 * from the phone has that key, so her server and her computer both check it.
 */
export function isConfirmedOnPhone(
  { covers, authenticatorData, clientDataJSON, signature, ...rest }: PhoneConfirmation, publicKeyDerBase64: string, artifactId: string, asked: Pick<LockedChangeAsked, "id" | "from" | "to">
): boolean {
  if (!covers.includes(lockedChangeLine(artifactId, asked, sha256Hex(confirmedWords(asked))))) return false;
  if (!verifyHubText(publicKeyDerBase64, confirmationSigningText({ ...rest, covers, authenticatorData, clientDataJSON }), signature)) return false;
  try {
    const answered = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8")) as { type?: unknown; challenge?: unknown; origin?: unknown };
    const data = Buffer.from(authenticatorData, "base64url");
    const flags = data[32] ?? 0;
    return (answered.type === "webauthn.get" || answered.type === "webauthn.create") && answered.challenge === sha256(confirmedText(covers)).toString("base64url") &&
      data.subarray(0, 32).equals(sha256(new URL(String(answered.origin)).hostname)) && (flags & USER_PRESENT) !== 0 && (flags & USER_VERIFIED) !== 0;
  } catch {
    return false;
  }
}
