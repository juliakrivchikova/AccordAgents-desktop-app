import { isDeviceEventBlobReference, type DeviceEventBlobReference } from "./deviceEventBlobs";
import { isAcceptableHubUrl } from "./hubProtocol";
import { isHex32, type MachineDiskKeyRecord } from "./machineDiskKey";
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

/*
 * An AWS instance joins the same way without a secret (2.2, «AWS — без
 * секрета в UserData»): its start-up data carries the package unsealed and a
 * token that opens only the program download and the claim. The machine
 * proves it is that instance with a GetCallerIdentity request signed by the
 * instance's identity role over a challenge its owner's computer issued, this
 * server's id and its own key; the computer sends it to STS itself and takes
 * the machine only for the instance it launched.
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
  /** The machine program's archive on this server: what the link lets a
   *  machine download before it has a key (POST /v1/machine/runtime). */
  runtime?: DeviceEventBlobReference;
  /** "aws": the machine proves an AWS instance, not the link's secret; the
   *  token is in the instance's start-up data and nothing is sealed. */
  proof?: "aws";
}

/** The machine program a machine installs from its owner's server: named by
 *  its owner (sealed in the link's package, or in what the owner put in the
 *  AWS instance's start-up data), so the server cannot swap it. */
export interface MachineRuntimeOffer {
  version: string;
  /** The release's tree digest: its directory on the machine. */
  digest: string;
  /** A deterministic .tar.gz of the release, by its sha256. */
  archive: DeviceEventBlobReference;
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
  /** The program to install; a link from a computer before it had none. */
  runtime?: MachineRuntimeOffer;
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
  /** A virtual machine with an encrypted disk: the hash of the key record
   *  it files with this claim (shared/machineDiskKey.ts), so the server
   *  keeps exactly what the machine signed. */
  diskKeyHash?: string;
}

/** What the owner's computer puts in an AWS instance's start-up data: one
 *  JSON line the loader and `--join` read on stdin, as a link. */
export interface MachineAwsJoinParams {
  version: 1;
  kind: "aws";
  token: string;
  package: MachineJoinPackage;
}

/** A GetCallerIdentity request the instance signed, as its owner's computer
 *  sends it to STS: the headers only (the address and the body are the
 *  computer's own, so the signature fits nothing else). */
export interface MachineAwsProof {
  /** The STS region the request is signed for. */
  region: string;
  headers: Record<string, string>;
}

/** POST /v1/machine/join: the link checked, nothing spent. */
export interface HubMachineJoinCheckRequest {
  token: string;
}

export interface HubMachineJoinCheckResponse {
  ok: true;
  invite: HubMachineInvite;
  /** Empty for an AWS instance: its package is in its start-up data. */
  sealedPackage: string;
  /** "open" until a machine claims it; then that claim's state. */
  state: "open" | HubMachineClaimState;
  /** An AWS instance's: what its next proof signs. */
  challenge?: string;
}

/** POST /v1/machine/enroll, unsigned: the body proves the machine's key, and
 *  the confirmation proves to the owner that it knew S. Sent again, it asks
 *  how the claim stands. */
export interface HubMachineEnrollRequest {
  token: string;
  claim: HubMachineClaim;
  claimSignature: string;
  /** A link's: HMAC-SHA256 with the confirmation key from S over the claim's text. */
  confirmation?: string;
  /** An AWS instance's, over the challenge it was given. */
  awsProof?: MachineAwsProof;
  /** Its disk's key record, whose hash the claim names: kept with the first
   *  claim only, never changed or brought back by one sent again. */
  diskKey?: MachineDiskKeyRecord;
}

export type HubMachineClaimState = "pending" | "accepted" | "refused";

export interface HubMachineEnrollResponse {
  ok: true;
  state: HubMachineClaimState;
  /** Accepted: the machine's enrollment, sealed for its key by the owner. */
  sealedEnrollment?: string;
  /** An AWS instance's current challenge: one other than the one it signed
   *  asks for a fresh proof (the owner's computer found the last expired). */
  challenge?: string;
  /** The hash of the disk key record the server keeps for this machine,
   *  taken over what it stored: the machine switches to its encrypted disk
   *  only when it is its own. */
  diskKeyHash?: string;
}

/** A claim as the owner reads it with its roster. */
export interface HubMachineClaimRecord {
  invite: HubMachineInvite;
  inviteSignature: string;
  claim: HubMachineClaim;
  claimSignature: string;
  /** A link's claim. */
  confirmation?: string;
  /** An AWS instance's claim, with the challenge the server holds now. */
  awsProof?: MachineAwsProof;
  challenge?: string;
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
/** How `accordagents-machine --join` and the loader exit when the owner's
 *  server or computer refused the machine for good: its setup stops trying. */
export const MACHINE_JOIN_REFUSED_EXIT_CODE = 2;
/** POST {token}: the program's archive, for a link that names one. */
export const HUB_MACHINE_RUNTIME_PATH = "/v1/machine/runtime";
/** PUT {inviteId, challenge} (owner): what an AWS instance signs next. */
export const HUB_MACHINE_CHALLENGE_PATH = "/v1/machine-challenge";
/** POST {inviteId} (owner): an invite no machine claimed is withdrawn. */
export const HUB_MACHINE_INVITE_REVOKE_PATH = "/v1/machine-invites/revoke";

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

/** A token or a challenge: 32 random bytes, unpadded base64url. */
export const isMachineJoinNonce = isMachineJoinSecret;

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

/** Whether two addresses name the same server (a machine's owner moved
 *  servers only when they do not). */
export function sameHubUrl(a: string, b: string): boolean {
  return normalHubUrl(a) === normalHubUrl(b);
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
    time(invite!.issuedAt) && time(invite!.expiresAt) && (invite!.runtime === undefined || isMachineRuntimeArchive(invite!.runtime)) &&
    (invite!.proof === undefined || invite!.proof === "aws");
}

/** The headers an instance's proof is made of, each signed. */
export const MACHINE_AWS_PROOF_HEADERS = [
  "authorization", "content-type", "host", "x-amz-date", "x-amz-security-token",
  "x-accordagents-challenge", "x-accordagents-server", "x-accordagents-machine-key"
] as const;

export function isMachineAwsProof(value: unknown): value is MachineAwsProof {
  const proof = value as Partial<MachineAwsProof> | undefined;
  if (!proof || typeof proof.region !== "string" || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(proof.region) || !proof.headers || typeof proof.headers !== "object") return false;
  const names = Object.keys(proof.headers);
  return names.length === MACHINE_AWS_PROOF_HEADERS.length && MACHINE_AWS_PROOF_HEADERS.every((name) => {
    const value = (proof.headers as Record<string, unknown>)[name];
    return typeof value === "string" && value.length > 0 && value.length <= 4096 && !CONTROL.test(value);
  });
}

export function isMachineAwsJoinParams(value: unknown): value is MachineAwsJoinParams {
  const params = value as Partial<MachineAwsJoinParams> | undefined;
  return Boolean(params) && params!.version === 1 && params!.kind === "aws" && isMachineJoinNonce(params!.token) &&
    isMachineJoinPackage(params!.package) && params!.package.runtime !== undefined;
}

/** What a machine was given to join with: a Server link, or an AWS
 *  instance's start-up line; undefined when it is neither. */
export function parseMachineJoinStart(text: string): { kind: "link"; hubUrl: string; secret: string } | { kind: "aws"; params: MachineAwsJoinParams } | undefined {
  const line = text.trim();
  if (line.startsWith("{")) {
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return undefined; }
    return isMachineAwsJoinParams(parsed) ? { kind: "aws", params: parsed } : undefined;
  }
  const link = parseMachineServerLink(line);
  return link ? { kind: "link", ...link } : undefined;
}

/** A program archive the server keeps for machines: at most 64 MB. */
export const MACHINE_RUNTIME_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;

function isMachineRuntimeArchive(value: unknown): value is DeviceEventBlobReference {
  return isDeviceEventBlobReference(value) && value.byteLength <= MACHINE_RUNTIME_ARCHIVE_MAX_BYTES;
}

export function isMachineRuntimeOffer(value: unknown): value is MachineRuntimeOffer {
  const offer = value as Partial<MachineRuntimeOffer> | undefined;
  return Boolean(offer) && typeof offer!.version === "string" && /^[0-9A-Za-z.+-]{1,64}$/.test(offer!.version) &&
    typeof offer!.digest === "string" && /^[0-9a-f]{64}$/.test(offer!.digest) && isMachineRuntimeArchive(offer!.archive);
}

export function isMachineJoinPackage(value: unknown): value is MachineJoinPackage {
  const pkg = value as Partial<MachineJoinPackage> | undefined;
  return Boolean(pkg) && pkg!.version === 1 && isMachineInviteId(pkg!.inviteId) && text(pkg!.hubId, 200) &&
    typeof pkg!.hubUrl === "string" && isAcceptableHubUrl(pkg!.hubUrl) && text(pkg!.hubPublicKeyDerBase64, 200) &&
    text(pkg!.ownerDeviceId, 200) && text(pkg!.ownerPublicKeyDerBase64, 200) && text(pkg!.ownerName, 200) && time(pkg!.expiresAt) &&
    (pkg!.runtime === undefined || isMachineRuntimeOffer(pkg!.runtime));
}

export function isHubMachineClaim(value: unknown): value is HubMachineClaim {
  const claim = value as Partial<HubMachineClaim> | undefined;
  return Boolean(claim) && claim!.version === 1 && isMachineInviteId(claim!.inviteId) && text(claim!.hubId, 200) &&
    text(claim!.deviceId, 200) && text(claim!.publicKeyDerBase64, 200) && text(claim!.name, 100) &&
    typeof claim!.platform === "string" && /^[a-z0-9]+-[a-z0-9_]+$/.test(claim!.platform) && claim!.platform.length <= 40 && time(claim!.claimedAt) &&
    (claim!.diskKeyHash === undefined || isHex32(claim!.diskKeyHash));
}

/** Only the fields the protocol names, in their order: what is signed and
 *  stored is exactly what was checked. */
export function canonicalMachineClaim(claim: HubMachineClaim): HubMachineClaim {
  return {
    version: 1, inviteId: claim.inviteId, hubId: claim.hubId, deviceId: claim.deviceId, publicKeyDerBase64: claim.publicKeyDerBase64,
    name: claim.name, platform: claim.platform, claimedAt: claim.claimedAt,
    ...(claim.diskKeyHash ? { diskKeyHash: claim.diskKeyHash } : {})
  };
}

export function canonicalMachineInvite(invite: HubMachineInvite): HubMachineInvite {
  return {
    version: 1, inviteId: invite.inviteId, hubId: invite.hubId, issuerDeviceId: invite.issuerDeviceId, tokenHash: invite.tokenHash,
    issuedAt: invite.issuedAt, expiresAt: invite.expiresAt,
    ...(invite.runtime ? { runtime: {
      type: "device.event.blob", blobHash: invite.runtime.blobHash, byteLength: invite.runtime.byteLength, fragments: invite.runtime.fragments
    } } : {}),
    ...(invite.proof === "aws" ? { proof: "aws" as const } : {})
  };
}
