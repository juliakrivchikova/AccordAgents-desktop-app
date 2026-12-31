import { base64ToBytes, base64Url, signHubTextWeb, type HubDeviceIdentity } from "../../shared/hubDeviceClient";
import { confirmationSigningText, confirmedText } from "../../shared/confirmedChange";
import type { PhoneConfirmation } from "../../shared/types";
import { AnswerError } from "../protocol/failures";
import type { KeptPasskey, LocalStore } from "../storage/local";

/** She may have deleted it in the phone's settings, which looks the same as her saying no: after so many, another is made. */
const MISSES = 2;

/** What the system asks with, by the name she knows it by. */
export const PRESENCE_NAME = /iPhone|iPad|Macintosh/.test(navigator.userAgent) ? "Face ID" : "your screen lock";

const encoder = new TextEncoder();
const passkeyIn = (kept: unknown): KeptPasskey | undefined => typeof (kept as KeptPasskey | undefined)?.id === "string" ? kept as KeptPasskey : undefined;

export interface Presence {
  /** The phone's word that it is she who agrees to `covers` (lockedChange.ts). Call it from her tap: the system opens its window for nothing else. */
  confirm(covers: string[]): Promise<PhoneConfirmation>;
}

/** Makes sure that it is the User, with the window of the phone's system (WebAuthn): Face ID, or the phone's passcode. */
export const createPresence = ({ local, identity }: { local: Pick<LocalStore, "read" | "write">; identity: () => Promise<HubDeviceIdentity> }): Presence => ({
  confirm: async (covers) => {
    if (!window.PublicKeyCredential || !await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) {
      throw new AnswerError("This phone has no way to confirm that it is you. Allow the change on your computer.");
    }
    const own = await identity();
    const challenge = await crypto.subtle.digest("SHA-256", encoder.encode(confirmedText(covers)));
    const kept = passkeyIn(local.read("passkey"));
    const known = kept && kept.misses < MISSES ? kept : undefined;
    let credential: PublicKeyCredential;
    try {
      credential = (known ? await ask(challenge, known.id) : await make(challenge, own.deviceId)) as PublicKeyCredential;
    } catch (error) {
      if (known) local.write("passkey", { ...known, misses: known.misses + 1 });
      console.warn("The system did not confirm that it is her.", error);
      throw new AnswerError(`${PRESENCE_NAME.replace("your", "Your")} did not confirm that it is you.`);
    }
    local.write("passkey", { id: credential.id, misses: 0 });
    const { response } = credential;
    const answer = {
      deviceId: own.deviceId, covers,
      authenticatorData: base64Url(new Uint8Array(known ? (response as AuthenticatorAssertionResponse).authenticatorData : (response as AuthenticatorAttestationResponse).getAuthenticatorData())),
      clientDataJSON: base64Url(new Uint8Array(response.clientDataJSON))
    };
    return { ...answer, signature: await signHubTextWeb(own, confirmationSigningText(answer)) };
  }
});

const ask = (challenge: ArrayBuffer, id: string): Promise<Credential | null> => navigator.credentials.get({
  publicKey: { challenge, userVerification: "required", allowCredentials: [{ type: "public-key", id: base64ToBytes(id.replace(/-/g, "+").replace(/_/g, "/")), transports: ["internal"] }] }
});

/** Making one asks for her face too. One for this phone: another in its place takes the old one's name. */
const make = (challenge: ArrayBuffer, deviceId: string): Promise<Credential | null> => navigator.credentials.create({
  publicKey: {
    challenge,
    rp: { name: "AccordAgents" },
    user: { id: encoder.encode(deviceId), name: "AccordAgents", displayName: "AccordAgents" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "required" }
  }
});
