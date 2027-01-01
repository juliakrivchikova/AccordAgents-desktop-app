import { createHash } from "node:crypto";
import { confirmationSigningText, confirmedText, confirmedWords, lockedChangeLine } from "../../../../shared/confirmedChange";
import type { LockedChangeAsked, PhoneConfirmation } from "../../../../shared/types";
import { type HubSigningIdentity, sha256Hex, signHubText } from "../../hubAuth";

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

/** What a paired phone sends when the User showed her face for one change. `flags`: present and verified, unless told otherwise. */
export function phoneConfirmed(phone: HubSigningIdentity, artifactId: string, asked: Pick<LockedChangeAsked, "id" | "from" | "to">, { flags = 5, challenge }: { flags?: number; challenge?: string } = {}): PhoneConfirmation {
  const covers = [lockedChangeLine(artifactId, asked, sha256Hex(confirmedWords(asked)))];
  const answered = { type: "webauthn.get", challenge: sha256(challenge ?? confirmedText(covers)).toString("base64url"), origin: "https://phone.test" };
  const answer = {
    deviceId: phone.originId, covers, clientDataJSON: Buffer.from(JSON.stringify(answered)).toString("base64url"),
    authenticatorData: Buffer.concat([sha256("phone.test"), Buffer.from([flags, 0, 0, 0, 0])]).toString("base64url")
  };
  return { ...answer, signature: signHubText(phone, confirmationSigningText(answer)) };
}
