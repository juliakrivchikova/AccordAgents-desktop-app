import { randomBytes, randomUUID } from "node:crypto";
import { deriveMachineChannelKey } from "../../shared/machineChannelKey";
import {
  MACHINE_INVITE_LIFETIME_MS, hubMachineClaimSigningText, hubMachineInviteSigningText, machineJoinEnrollmentRoom, machineServerLink, normalHubUrl,
  type HubMachineClaimRecord, type HubMachineInvite, type MachineAwsJoinParams, type MachineJoinPackage, type MachineRuntimeOffer
} from "../../shared/machineJoin";
import { deviceIdForPublicKey, sha256Hex, signHubText, verifyHubText, type HubSigningIdentity } from "./hubAuth";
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
  const invite = newInvite(owner, keys.tokenHash, now);
  return {
    link: machineServerLink(owner.hub.url, secret),
    invite,
    signature: signHubText(owner.identity, hubMachineInviteSigningText(invite)),
    sealedPackage: await sealChannelPayload(joinPackageFor(owner, invite), keys.sealKey),
    confirmKey: keys.confirmKey
  };
}

export interface MadeAwsMachineInvite {
  invite: HubMachineInvite;
  signature: string;
  /** The instance's start-up line: nothing in it is secret. */
  params: MachineAwsJoinParams;
  /** What the instance signs first. */
  challenge: string;
}

/** An AWS instance's invite (shared/machineJoin.ts): the package goes in its
 *  start-up data unsealed, with a token that opens only the program download
 *  and the claim; the instance proves itself over the challenge. */
export function makeAwsMachineInvite(owner: MachineInviteOwner & { runtime: MachineRuntimeOffer }, now = Date.now()): MadeAwsMachineInvite {
  const token = newMachineJoinNonce();
  const invite: HubMachineInvite = { ...newInvite(owner, sha256Hex(token), now), proof: "aws" };
  return {
    invite,
    signature: signHubText(owner.identity, hubMachineInviteSigningText(invite)),
    params: { version: 1, kind: "aws", token, package: joinPackageFor(owner, invite) },
    challenge: newMachineJoinNonce()
  };
}

/** 32 random bytes, as a token or a challenge is written. */
export function newMachineJoinNonce(): string {
  return randomBytes(32).toString("base64url");
}

function newInvite(owner: MachineInviteOwner, tokenHash: string, now: number): HubMachineInvite {
  return {
    version: 1,
    inviteId: `machine-invite-${randomUUID()}`,
    hubId: owner.hub.hubId,
    issuerDeviceId: owner.identity.originId,
    tokenHash,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + MACHINE_INVITE_LIFETIME_MS).toISOString(),
    ...(owner.runtime ? { runtime: owner.runtime.archive } : {})
  };
}

function joinPackageFor(owner: MachineInviteOwner, invite: HubMachineInvite): MachineJoinPackage {
  return {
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
}

/**
 * Why a claim the server holds is not taken, or undefined when it is: the
 * link is this computer's own (signed with its key, for this server), the
 * machine holds the key it names (it signed the claim with it) and knew the
 * link's secret (the confirmation, which the server cannot make). An AWS
 * instance's claim is checked here up to its proof, which STS answers
 * (machineAwsProof.ts).
 */
export function machineClaimRefusal(
  record: HubMachineClaimRecord,
  owner: { identity: Pick<HubSigningIdentity, "originId" | "publicKeyDerBase64">; hubId: string },
  proof: { confirmKey: Buffer } | { aws: true } | undefined
): string | undefined {
  const { invite, claim } = record;
  if (!proof || ("aws" in proof) !== (invite.proof === "aws")) return "unknown-link";
  if (invite.issuerDeviceId !== owner.identity.originId || invite.hubId !== owner.hubId ||
      !verifyHubText(owner.identity.publicKeyDerBase64, hubMachineInviteSigningText(invite), record.inviteSignature)) {
    return "not-own-link";
  }
  if (claim.inviteId !== invite.inviteId || claim.hubId !== owner.hubId) return "other-link";
  if (deviceIdForPublicKey(claim.publicKeyDerBase64) !== claim.deviceId ||
      !verifyHubText(claim.publicKeyDerBase64, hubMachineClaimSigningText(claim), record.claimSignature)) {
    return "bad-machine-signature";
  }
  if ("confirmKey" in proof && !machineClaimConfirmed(proof.confirmKey, claim, record.confirmation ?? "")) return "bad-confirmation";
  if ("aws" in proof && (!record.awsProof || !record.challenge)) return "no-proof";
  return undefined;
}

/** The machine's enrollment, sealed for the key it claimed with. */
export function sealMachineEnrollment(identity: HubSigningIdentity, record: HubMachineClaimRecord, enrollment: unknown): Promise<string> {
  return sealChannelPayload(enrollment, deriveMachineChannelKey(identity, record.claim.publicKeyDerBase64, machineJoinEnrollmentRoom(record.invite.inviteId)));
}
