import { isAcceptableHubUrl } from "./hubProtocol";
import { stableJson } from "./stableJson";

/**
 * A machine joins the User's server by a Server link (agreement «единый
 * механизм обслуживания машин через сервер», 2.2): the User's computer makes
 * a secret S, and the link is `<server>/join#S`. From S come three keys: the
 * token the machine shows the server (the server keeps only its hash), the
 * key the join package is sealed with (the server cannot read it), and the
 * key the machine confirms its own key with (the server never learns it, so
 * knowing the token is not enough to put another key in the machine's place).
 */

/** The longest a Server link waits to be used. */
export const MACHINE_INVITE_LIFETIME_MS = 24 * 60 * 60_000;
/** How long a claim the owner has not settled is kept on the server. */
export const MACHINE_CLAIM_KEPT_MS = 30 * 24 * 60 * 60_000;
/** How often a waiting machine asks whether its owner accepted it. */
export const MACHINE_CLAIM_POLL_MS = 15_000;

/** What the owner registers on its server: nothing secret. */
export interface HubMachineInvite {
  version: 1;
  inviteId: string;
  hubId: string;
  issuerDeviceId: string;
  /** sha256 hex of the token derived from S. */
  tokenHash: string;
  issuedAt: string;
  expiresAt: string;
}

/** What the link opens, sealed with the key derived from S: whose server it
 *  is and how to reach and recognize it, and whom the machine trusts. */
export interface MachineJoinPackage {
  version: 1;
  inviteId: string;
  hubId: string;
  hubUrl: string;
  /** The server's own key (it proves itself with it, /v1/health?proof). */
  hubPublicKeyDerBase64: string;
  /** The computer that accepts the machine and commands it. */
  ownerDeviceId: string;
  ownerPublicKeyDerBase64: string;
  /** Who made the link, for "Lena's server". */
  ownerName: string;
  expiresAt: string;
}

/** What the machine files with its own key. */
export interface HubMachineClaim {
  version: 1;
  inviteId: string;
  hubId: string;
  deviceId: string;
  publicKeyDerBase64: string;
  /** What the machine calls itself (the Mac it runs on, its host name). */
  name: string;
  /** `linux-arm64`, `linux-x64`… */
  platform: string;
  claimedAt: string;
}

/** POST /v1/machine/join: the link checked, nothing spent. */
export interface HubMachineJoinCheckRequest {
  token: string;
}

export interface HubMachineJoinCheckResponse {
  ok: true;
  invite: HubMachineInvite;
  sealedPackage: string;
  /** "open" until a machine claims it; then that claim's state. */
  state: "open" | HubMachineClaimState;
}

/** POST /v1/machine/enroll, unsigned: the body proves the machine's key, and
 *  the confirmation proves to the owner that it knew S. Sent again, it asks
 *  how the claim stands. */
export interface HubMachineEnrollRequest {
  token: string;
  claim: HubMachineClaim;
  claimSignature: string;
  /** HMAC-SHA256 with the confirmation key from S over the claim's text. */
  confirmation: string;
}

export type HubMachineClaimState = "pending" | "accepted" | "refused";

export interface HubMachineEnrollResponse {
  ok: true;
  state: HubMachineClaimState;
  /** Accepted: the machine's enrollment, sealed for its key by the owner. */
  sealedEnrollment?: string;
}

/** A claim as the owner reads it with its roster. */
export interface HubMachineClaimRecord {
  invite: HubMachineInvite;
  inviteSignature: string;
  claim: HubMachineClaim;
  claimSignature: string;
  confirmation: string;
  state: HubMachineClaimState;
  claimedAt: string;
}

/** PUT /v1/machine-claims (owner): how the owner settled one claim. */
export interface HubMachineClaimSettlement {
  inviteId: string;
  deviceId: string;
  outcome: "accepted" | "refused";
  /** Accepted: the enrollment sealed for the machine. */
  sealedEnrollment?: string;
}

export const HUB_MACHINE_INVITES_PATH = "/v1/machine-invites";
export const HUB_MACHINE_CLAIMS_PATH = "/v1/machine-claims";
export const HUB_MACHINE_JOIN_PATH = "/v1/machine/join";
export const HUB_MACHINE_ENROLL_PATH = "/v1/machine/enroll";

export function hubMachineInviteSigningText(invite: HubMachineInvite): string {
  return `accord-hub-machine-invite-v1\n${stableJson(invite)}`;
}

export function hubMachineClaimSigningText(claim: HubMachineClaim): string {
  return `accord-hub-machine-claim-v1\n${stableJson(claim)}`;
}

/** The room a machine's enrollment is sealed in for it. */
export function machineJoinEnrollmentRoom(inviteId: string): string {
  return `machine-join:${inviteId}`;
}

/** An invite's id, as the computer makes it. */
export function isMachineInviteId(value: unknown): value is string {
  return typeof value === "string" && /^machine-invite-[A-Za-z0-9-]{8,80}$/.test(value);
}

/** S: 32 bytes, unpadded base64url. */
export function isMachineJoinSecret(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** The link the User sends: the server's address with S after `#`, which a
 *  browser never sends anywhere. */
export function machineServerLink(hubUrl: string, secret: string): string {
  return `${normalHubUrl(hubUrl)}/join#${secret}`;
}

/** A server address spelled one way, as a link is read back (the host in
 *  lower case, no default port, no trailing slash): what a link, its package
 *  and the enrollment name is compared in this form. */
export function normalHubUrl(hubUrl: string): string {
  try {
    const url = new URL(hubUrl.trim());
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return hubUrl.trim().replace(/\/+$/, "");
  }
}

/** A pasted link read back; undefined when it is not one. */
export function parseMachineServerLink(text: string): { hubUrl: string; secret: string } | undefined {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return undefined; }
  const secret = url.hash.replace(/^#/, "");
  if (!isMachineJoinSecret(secret) || !url.pathname.endsWith("/join") || url.search || url.username || url.password) return undefined;
  const hubUrl = normalHubUrl(`${url.origin}${url.pathname.slice(0, -"/join".length)}`);
  return isAcceptableHubUrl(hubUrl) ? { hubUrl, secret } : undefined;
}

const CONTROL = /[\u0000-\u001f\u007f]/;

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !CONTROL.test(value);
}

function time(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

export function isHubMachineInvite(value: unknown): value is HubMachineInvite {
  const invite = value as Partial<HubMachineInvite> | undefined;
  return Boolean(invite) && invite!.version === 1 && isMachineInviteId(invite!.inviteId) && text(invite!.hubId, 200) &&
    text(invite!.issuerDeviceId, 200) && typeof invite!.tokenHash === "string" && /^[0-9a-f]{64}$/.test(invite!.tokenHash) &&
    time(invite!.issuedAt) && time(invite!.expiresAt);
}

export function isMachineJoinPackage(value: unknown): value is MachineJoinPackage {
  const pkg = value as Partial<MachineJoinPackage> | undefined;
  return Boolean(pkg) && pkg!.version === 1 && isMachineInviteId(pkg!.inviteId) && text(pkg!.hubId, 200) &&
    typeof pkg!.hubUrl === "string" && isAcceptableHubUrl(pkg!.hubUrl) && text(pkg!.hubPublicKeyDerBase64, 200) &&
    text(pkg!.ownerDeviceId, 200) && text(pkg!.ownerPublicKeyDerBase64, 200) && text(pkg!.ownerName, 200) && time(pkg!.expiresAt);
}

export function isHubMachineClaim(value: unknown): value is HubMachineClaim {
  const claim = value as Partial<HubMachineClaim> | undefined;
  return Boolean(claim) && claim!.version === 1 && isMachineInviteId(claim!.inviteId) && text(claim!.hubId, 200) &&
    text(claim!.deviceId, 200) && text(claim!.publicKeyDerBase64, 200) && text(claim!.name, 100) &&
    typeof claim!.platform === "string" && /^[a-z0-9]+-[a-z0-9_]+$/.test(claim!.platform) && claim!.platform.length <= 40 && time(claim!.claimedAt);
}

/** Only the fields the protocol names, in their order: what is signed and
 *  stored is exactly what was checked. */
export function canonicalMachineClaim(claim: HubMachineClaim): HubMachineClaim {
  return {
    version: 1, inviteId: claim.inviteId, hubId: claim.hubId, deviceId: claim.deviceId, publicKeyDerBase64: claim.publicKeyDerBase64,
    name: claim.name, platform: claim.platform, claimedAt: claim.claimedAt
  };
}

export function canonicalMachineInvite(invite: HubMachineInvite): HubMachineInvite {
  return {
    version: 1, inviteId: invite.inviteId, hubId: invite.hubId, issuerDeviceId: invite.issuerDeviceId, tokenHash: invite.tokenHash,
    issuedAt: invite.issuedAt, expiresAt: invite.expiresAt
  };
}
