import { randomUUID } from "node:crypto";
import { deriveMachineChannelKey } from "../../shared/machineChannelKey";
import {
  MACHINE_INVITE_LIFETIME_MS, hubMachineClaimSigningText, hubMachineInviteSigningText, machineJoinEnrollmentRoom, machineServerLink, normalHubUrl,
  type HubMachineClaimRecord, type HubMachineInvite, type MachineJoinPackage, type MachineRuntimeOffer
} from "../../shared/machineJoin";
import { deviceIdForPublicKey, signHubText, verifyHubText, type HubSigningIdentity } from "./hubAuth";
import { sealChannelPayload } from "./machineChannelSealing";
import { machineClaimConfirmed, machineJoinKeys, newMachineJoinSecret } from "./machineJoinCrypto";

/** What the owner's computer needs to make a Server link. */
export interface MachineInviteOwner {
  identity: HubSigningIdentity;
  hub: { url: string; hubId: string; hubKey: string };
  /** Shown to whoever creates the machine: "<name>'s server". */
  ownerName: string;
  /** The program the machine installs, already on the server. */
  runtime?: MachineRuntimeOffer;
}

export interface MadeMachineInvite {
  link: string;
  invite: HubMachineInvite;
  signature: string;
  sealedPackage: string;
  confirmKey: Buffer;
}

/** A new Server link (shared/machineJoin.ts): the invite the server keeps,
 *  signed, and the package only the link opens. */
export async function makeMachineInvite(owner: MachineInviteOwner, now = Date.now()): Promise<MadeMachineInvite> {
  const secret = newMachineJoinSecret();
  const keys = machineJoinKeys(secret);
  const invite: HubMachineInvite = {
    version: 1,
    inviteId: `machine-invite-${randomUUID()}`,
    hubId: owner.hub.hubId,
    issuerDeviceId: owner.identity.originId,
    tokenHash: keys.tokenHash,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + MACHINE_INVITE_LIFETIME_MS).toISOString(),
    ...(owner.runtime ? { runtime: owner.runtime.archive } : {})
  };
  const joinPackage: MachineJoinPackage = {
    version: 1,
    inviteId: invite.inviteId,
    hubId: owner.hub.hubId,
    hubUrl: normalHubUrl(owner.hub.url),
    hubPublicKeyDerBase64: owner.hub.hubKey,
    ownerDeviceId: owner.identity.originId,
    ownerPublicKeyDerBase64: owner.identity.publicKeyDerBase64,
    ownerName: owner.ownerName.trim().slice(0, 200) || "Owner",
    expiresAt: invite.expiresAt,
    ...(owner.runtime ? { runtime: owner.runtime } : {})
  };
  return {
    link: machineServerLink(owner.hub.url, secret),
    invite,
    signature: signHubText(owner.identity, hubMachineInviteSigningText(invite)),
    sealedPackage: await sealChannelPayload(joinPackage, keys.sealKey),
    confirmKey: keys.confirmKey
  };
}

/**
 * Why a claim the server holds is not taken, or undefined when it is: the
 * link is this computer's own (signed with its key, for this server), the
 * machine holds the key it names (it signed the claim with it) and knew the
 * link's secret (the confirmation, which the server cannot make).
 */
export function machineClaimRefusal(
  record: HubMachineClaimRecord,
  owner: { identity: Pick<HubSigningIdentity, "originId" | "publicKeyDerBase64">; hubId: string },
  confirmKey: Buffer | undefined
): string | undefined {
  const { invite, claim } = record;
  if (!confirmKey) return "unknown-link";
  if (invite.issuerDeviceId !== owner.identity.originId || invite.hubId !== owner.hubId ||
      !verifyHubText(owner.identity.publicKeyDerBase64, hubMachineInviteSigningText(invite), record.inviteSignature)) {
    return "not-own-link";
  }
  if (claim.inviteId !== invite.inviteId || claim.hubId !== owner.hubId) return "other-link";
  if (deviceIdForPublicKey(claim.publicKeyDerBase64) !== claim.deviceId ||
      !verifyHubText(claim.publicKeyDerBase64, hubMachineClaimSigningText(claim), record.claimSignature)) {
    return "bad-machine-signature";
  }
  if (!machineClaimConfirmed(confirmKey, claim, record.confirmation)) return "bad-confirmation";
  return undefined;
}

/** The machine's enrollment, sealed for the key it claimed with. */
export function sealMachineEnrollment(identity: HubSigningIdentity, record: HubMachineClaimRecord, enrollment: unknown): Promise<string> {
  return sealChannelPayload(enrollment, deriveMachineChannelKey(identity, record.claim.publicKeyDerBase64, machineJoinEnrollmentRoom(record.invite.inviteId)));
}
