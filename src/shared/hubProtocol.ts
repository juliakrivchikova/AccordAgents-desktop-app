/**
 * The User's own server ("hub"): the owner of every chat (agreements Д1–Д13;
 * the operations, the feed and the chat pages are in hubOps.ts), its roster
 * of the User's devices, the phone's pairing, pictures and avatars, and the
 * rooms where the computer and its machines pass live control messages.
 *
 * Every request is signed by the device's own Ed25519 key; the hub answers
 * only devices on its roster, which the desktop that set it up keeps.
 */

import type { CliStartDefaultsByKind } from "./cliStartDefaults";
import type { ChatAgentMode, ChatAgentPermissions, ChatForkSeenReply, ChatParticipant, ChatParticipantRequestPermission, ChatProviderKind, ChatSkillMention, ChatViewMode, PlanUsageProvider, PlanUsageSnapshot } from "./types";
import type { NewChatMemberOption, NewChatProviderOffer } from "./newChat";
import type { ForkToNewChatOffer } from "./forkToNewChat";
import type { MachineProgressFrame } from "./machineProgress";
import { stableJson } from "./stableJson";
import type { HubMachineClaimRecord } from "./machineJoin";

/** 2: phones pair with the hub itself (one-time invites), read and write
 *  only through it with their own signatures, and are rung by it. */
export const HUB_PROTOCOL_VERSION = 2;
/** The first protocol a phone can pair with and work through. */
export const HUB_PHONE_PROTOCOL_VERSION = 2;

/** What a device is to the hub. The owner is the desktop that set it up and
 *  the only device that may change the roster. */
export const HUB_DEVICE_ROLES = ["owner", "desktop", "machine", "phone"] as const;
export type HubDeviceRole = typeof HUB_DEVICE_ROLES[number];
/** The roles a roster entry may name (the owner is set once, at setup). */
export const HUB_ROSTER_ROLES = ["desktop", "machine", "phone"] as const;
/** The side a device takes in a room. */
export type HubRoomRole = "desktop" | "machine" | "phone";

export function hubRoomRole(role: HubDeviceRole): HubRoomRole {
  return role === "owner" ? "desktop" : role;
}

export interface HubDevice {
  deviceId: string;
  publicKeyDerBase64: string;
  role: HubDeviceRole;
  name: string;
  addedAt: string;
  /** For a cloud machine: the desktop's id for it, which its members carry
   *  as `homeMachineId`, so the hub knows whose replies are its own. */
  machineId?: string;
  /** For a phone: what it may read. A phone without one reads nothing. */
  scope?: HubPhoneScope;
  /** For a phone: the owner's invite it enrolled with. */
  inviteId?: string;
}

/** Signed request header: `Authorization: Accord <deviceId>.<ms>.<nonce>.<signature>`. */
export const HUB_AUTH_SCHEME = "Accord";
/** How far a request's clock may be from the hub's. */
export const HUB_AUTH_MAX_SKEW_MS = 5 * 60_000;

/** The exact bytes a device signs for one request. */
export function hubRequestSigningText(request: {
  method: string;
  pathWithQuery: string;
  timestampMs: number;
  nonce: string;
  bodySha256Hex: string;
}): string {
  return [
    "accord-hub-request-v1",
    request.method.toUpperCase(),
    request.pathWithQuery,
    String(request.timestampMs),
    request.nonce,
    `sha256:${request.bodySha256Hex}`
  ].join("\n");
}

/** The live socket's word that the server accepted something new: the
 *  newest place in its order of operations (HUB_FEED_PATH reads from it). */
export interface HubLiveOps {
  type: "ops";
  head: number;
}

/** GET /v1/health, unauthenticated: enough to check a pasted setup result. */
export interface HubHealth {
  ok: true;
  protocol: number;
  hubId: string;
  version: string;
  /** The newest place in the server's feed of operations. */
  head: number;
  /** This hub pins and serves generic file attachments (`metadata.fileAttachments`). */
  fileAttachmentsSupported?: boolean;
  /** This hub keeps what the User attaches wherever else she writes to an agent (an answer on a card, a task, an edit of a queued message), and it reaches that agent. */
  writtenFilesSupported?: boolean;
  /** Operations may come to this hub packed (gzip, as content-encoding says). */
  packedOpsSupported?: boolean;
  /** Asked with `?proof=<challenge>`: the server's own key and its signature
   *  over hubProofSigningText, so a device that knows the key knows it is
   *  talking to this server and not to whoever answers at its address now. */
  proof?: HubProof;
}

export interface HubProof {
  hubKey: string;
  signature: string;
}

/** A challenge a device sends to have the server prove it is itself. */
export const HUB_PROOF_CHALLENGE = /^[A-Za-z0-9_-]{16,128}$/;

/** The exact text a server signs to prove itself to a device's challenge. */
export function hubProofSigningText(hubId: string, challenge: string): string {
  return ["accord-hub-proof-v1", hubId, challenge].join("\n");
}

/** PUT /v1/roster (owner only): the whole roster, owner included. */
export interface HubRosterRequest {
  devices: Array<Omit<HubDevice, "addedAt">>;
  /** Phone invites the owner has settled: a phone enrolled with one of these
   *  stays only while the list names it. A phone enrolled with an invite the
   *  owner has not settled yet (it enrolled while the desktop was away) is
   *  kept as the invite admitted it. */
  resolvedInviteIds?: string[];
}

/** GET /v1/roster (owner only): the roster, and for each phone that enrolled
 *  with an invite, what it enrolled with. The owner learns a phone that
 *  paired while it was away from here, checks the invite is its own and the
 *  acceptance is the phone's (verifyHubPhoneEnrollment), and names the
 *  phone from then on; the server checked the invite's token itself. */
export interface HubRosterResponse {
  devices: HubDevice[];
  enrollments?: HubPhoneEnrollmentRecord[];
  /** Machines that claimed one of the owner's Server links and wait for it. */
  machineClaims?: HubMachineClaimRecord[];
  /** When each device that read the server's feed last did (a machine that
   *  works for the phone while the desktop is closed is active too). */
  feedReads?: Array<{ deviceId: string; readAt: string }>;
  /** The server was restored from a snapshot: it releases no virtual
   *  machine's disk key until the owner's computer puts its roster again. */
  diskKeysLocked?: true;
}

export interface HubPhoneEnrollmentRecord {
  deviceId: string;
  invite: HubPhoneInvite;
  inviteSignature: string;
  enrollment: HubPhoneEnrollment;
  enrollmentSignature: string;
}

/** What a phone may read: every chat, or one. */
export type HubPhoneScope = { scope: "device" } | { scope: "conversation"; conversationId: string };

export function isHubPhoneScope(value: unknown): value is HubPhoneScope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { scope?: unknown; conversationId?: unknown };
  if (record.scope === "device") return true;
  return record.scope === "conversation" && typeof record.conversationId === "string" && record.conversationId.length > 0 &&
    record.conversationId.length <= 200 && !/[\u0000-\u001f\u007f]/.test(record.conversationId);
}

/**
 * A one-time invitation for one phone, signed by the desktop that owns the
 * hub. The token itself travels only in the QR code; the hub keeps its hash
 * and admits the first phone that shows it before it expires.
 */
export interface HubPhoneInvite {
  version: 1;
  inviteId: string;
  hubId: string;
  issuerDeviceId: string;
  /** sha256 hex of the token. */
  tokenHash: string;
  scope: HubPhoneScope;
  name: string;
  issuedAt: string;
  expiresAt: string;
}

/** A phone's acceptance of an invite, signed with the phone's own key. */
export interface HubPhoneEnrollment {
  version: 1;
  hubId: string;
  tokenHash: string;
  deviceId: string;
  publicKeyDerBase64: string;
  name: string;
  enrolledAt: string;
}

/** Proof that a phone was invited by the owner and accepted with its key:
 *  any of the User's devices can check it with the owner's key alone, so a
 *  machine can answer a phone paired while the desktop was away. */
export interface HubPhoneCertificate {
  invite: HubPhoneInvite;
  inviteSignature: string;
  enrollment: HubPhoneEnrollment;
  enrollmentSignature: string;
  /** The invite's token, spent: the hub admits an invite once. */
  token: string;
}

/** POST /v1/phone/enroll, unsigned: the body proves the phone's key. */
export interface HubPhoneEnrollRequest {
  token: string;
  enrollment: HubPhoneEnrollment;
  signature: string;
}

export interface HubPhoneEnrollResponse {
  ok: true;
  hubId: string;
  deviceId: string;
  scope: HubPhoneScope;
  certificate: HubPhoneCertificate;
  protocol: number;
}

/** A device's own members' live progress (the computer's, a machine's) goes
 *  to the hub by this request: it is shown while the member runs and is
 *  worth nothing afterwards, so nothing keeps it. */
export const HUB_PROGRESS_PATH = "/v1/progress";
export interface HubProgressPost {
  frames: MachineProgressFrame[];
}

/** Each device's plan usage of its CLI accounts (types/planUsage.ts), put by
 *  the device that runs the members (the computer, a machine): its last
 *  value only, a few kilobytes, kept so a server restart loses nothing. The
 *  computer reads every device's (GET) to show a cloud member's ring as a
 *  local one's; a put is told on the live socket (HubLivePlanUsage). */
export const HUB_PLAN_USAGE_PATH = "/v1/plan-usage";
/** POST: the computer (or the phone) asks a machine to read its usage again
 *  now (HubLivePlanUsageRefresh on that machine's live socket). */
export const HUB_PLAN_USAGE_REFRESH_PATH = "/v1/plan-usage/refresh";
export const HUB_PLAN_USAGE_MAX_SNAPSHOTS = 6;
export const HUB_PLAN_USAGE_MAX_SNAPSHOT_BYTES = 2_048;

export interface PlanUsageReceipt {
  requestId: string;
  provider: PlanUsageProvider;
  failed?: "signed-out" | "read-failed";
}

// These fields describe a check and are transported alongside the original bounded CLI snapshot.
export function planUsageCheckFields(snapshot: Partial<PlanUsageSnapshot>) {
  const { checkedAt, attemptedAt, changedAt, invalidated, needsVerification, failure, ordinaryUsageAllowed, spendControlReached } = snapshot;
  return { checkedAt, attemptedAt, changedAt, invalidated, needsVerification, failure, ordinaryUsageAllowed, spendControlReached };
}

export function planUsageUpload(snapshots: PlanUsageSnapshot[], receipt?: PlanUsageReceipt): HubPlanUsagePut {
  const checks: HubPlanUsagePut["checks"] = {};
  const readings = snapshots.map((snapshot) => {
    const fields = planUsageCheckFields(snapshot);
    checks[snapshot.provider] = fields;
    const reading = { ...snapshot };
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) delete reading[key];
    return reading;
  });
  return { snapshots: readings, checks, receipt, receiptsSupported: true };
}

export interface HubPlanUsagePut {
  checks?: Partial<Record<PlanUsageProvider, ReturnType<typeof planUsageCheckFields>>>;
  receiptsSupported?: boolean;
  receipt?: PlanUsageReceipt;
  snapshots: PlanUsageSnapshot[];
}

export interface HubPlanUsageDevice {
  deviceId: string;
  receiptsSupported?: boolean;
  /** The machine it is, as the server's roster names it. */
  machineId?: string;
  snapshots: PlanUsageSnapshot[];
  updatedAt: string;
}

export interface HubPlanUsageResponse {
  devices: HubPlanUsageDevice[];
}

export interface HubPlanUsageRefresh {
  requestId?: string;
  machineId: string;
  provider: PlanUsageProvider;
  /** The ring's own check: read sooner than a member's events would. */
  force?: boolean;
  /** The User pressed Refresh: read now, even during the pause after failures. */
  userRequested?: boolean;
}

/** The live word that a device put its plan usage (to every live device). */
export interface HubLivePlanUsage {
  type: "plan-usage";
  machineId?: string;
  receipt?: PlanUsageReceipt;
  deviceId: string;
}

/** The live word to a machine: read this CLI's plan usage again now. */
export interface HubLivePlanUsageRefresh {
  type: "plan-usage-refresh";
  requestId?: string;
  provider: PlanUsageProvider;
  force?: boolean;
  userRequested?: boolean;
}

export function hubPhoneInviteSigningText(invite: HubPhoneInvite): string {
  return `accord-hub-phone-invite-v1\n${stableJson(invite)}`;
}

export function hubPhoneEnrollmentSigningText(enrollment: HubPhoneEnrollment): string {
  return `accord-hub-phone-enroll-v1\n${stableJson(enrollment)}`;
}

/** An invite's id, as the desktop makes it (`invite-<uuid>`). */
export function isHubPhoneInviteId(value: unknown): value is string {
  return typeof value === "string" && /^invite-[A-Za-z0-9-]{8,80}$/.test(value);
}
/** The longest a phone invite may wait to be used (the desktop's last ten
 *  minutes); an unused one is forgotten this long after it lapsed. */
export const HUB_PHONE_INVITE_MAX_LIFETIME_MS = 24 * 60 * 60_000;

interface HubPhoneCheckCrypto {
  issuerDeviceId: string;
  issuerPublicKeyDerBase64: string;
  verify: (publicKeyDerBase64: string, text: string, signatureBase64: string) => boolean;
  sha256Hex: (text: string) => string;
  deviceIdForPublicKey: (publicKeyDerBase64: string) => string;
}

/** Checks a phone certificate with nothing but the owner's key, so it holds
 *  on any of the User's devices. Crypto is passed in: the desktop and the
 *  machines use node's, nothing else needs it. */
export function verifyHubPhoneCertificate(certificate: unknown, options: HubPhoneCheckCrypto): certificate is HubPhoneCertificate {
  if (!certificate || typeof certificate !== "object") return false;
  const cert = certificate as Partial<HubPhoneCertificate>;
  if (typeof cert.token !== "string" || !cert.invite || options.sha256Hex(cert.token) !== cert.invite.tokenHash) return false;
  return verifyHubPhoneEnrollment(certificate, options);
}

/** Everything a certificate proves but the token: the invite is the
 *  owner's, signed with its key, and the phone accepted it with its own key
 *  inside the invite's window. What the owner checks of a phone the server
 *  admitted (the server checked the token, which it does not keep). */
export function verifyHubPhoneEnrollment(record: unknown, options: HubPhoneCheckCrypto): record is Pick<HubPhoneCertificate, "invite" | "inviteSignature" | "enrollment" | "enrollmentSignature"> {
  if (!record || typeof record !== "object") return false;
  const cert = record as Partial<HubPhoneCertificate>;
  const invite = cert.invite;
  const enrollment = cert.enrollment;
  if (!invite || !enrollment || typeof cert.inviteSignature !== "string" || typeof cert.enrollmentSignature !== "string") return false;
  if (invite.version !== 1 || enrollment.version !== 1 || invite.issuerDeviceId !== options.issuerDeviceId) return false;
  if (!isHubPhoneInviteId(invite.inviteId) || !isHubPhoneScope(invite.scope)) return false;
  if (invite.hubId !== enrollment.hubId || invite.tokenHash !== enrollment.tokenHash) return false;
  if (typeof enrollment.publicKeyDerBase64 !== "string" || options.deviceIdForPublicKey(enrollment.publicKeyDerBase64) !== enrollment.deviceId) return false;
  const enrolledAt = Date.parse(enrollment.enrolledAt);
  const expiresAt = Date.parse(invite.expiresAt);
  const issuedAt = Date.parse(invite.issuedAt);
  // Accepted inside its window (the hub's clock decides; a few minutes either
  // side are a phone's clock, not a late acceptance).
  if (!Number.isFinite(enrolledAt) || !Number.isFinite(expiresAt) || !Number.isFinite(issuedAt) ||
      enrolledAt > expiresAt + HUB_AUTH_MAX_SKEW_MS || enrolledAt < issuedAt - HUB_AUTH_MAX_SKEW_MS) return false;
  try {
    return options.verify(options.issuerPublicKeyDerBase64, hubPhoneInviteSigningText(invite), cert.inviteSignature) &&
      options.verify(enrollment.publicKeyDerBase64, hubPhoneEnrollmentSigningText(enrollment), cert.enrollmentSignature);
  } catch {
    return false;
  }
}

/** The composer's catalog, published by the owner desktop (PUT /v1/catalog):
 *  what the phone offers after `/`, and the names it shows. */
export interface HubComposerCatalog {
  version: 1;
  publishedAt: string;
  /** Role labels by role config id. */
  roles: Record<string, string>;
  prompts: Array<{ id: string; label: string; trigger: string; body: string }>;
  /** The User's own skills (not a project's), as a skill mention carries
   *  them, with the providers each runs on. */
  skills: Array<ChatSkillMention & { providerKinds: ChatProviderKind[] }>;
  /** Custom avatars by id, as blobs the hub holds. */
  avatars: Record<string, { mimeType: string; blob: { type: "device.event.blob"; blobHash: string; byteLength: number; fragments: number } }>;
  /** What the phone's New chat offers, as the computer's does. */
  newChat?: HubNewChatOptions;
}

/** What a phone app of 1.11.12-beta.3 draws chats by, from every answer to
 *  GET /v1/phone/changes: it hid members' steps while `showMemberActions` was
 *  false. The switch is gone (the User, 2026-11-27); the server always says
 *  true so such an app shows them again. */
export interface HubPhoneDisplay {
  showMemberActions: boolean;
}

/** A new chat as the computer's New chat screen offers it, prepared by the
 *  computer so the phone puts it together the same way (src/shared/newChat). */
export interface HubNewChatOptions {
  /** The folders the computer's chats are in (its projects), newest first. */
  projects: Array<{ path: string; label: string }>;
  /** The folder a new chat starts in; none: without a folder. */
  defaultProject?: string;
  /** The main session every new chat has (docs/main-session.md); the phone
   *  puts it first (newChatParticipants) and names it in the chat's metadata
   *  (newChatMetadata). */
  mainSession?: ChatParticipant;
  /** The same main session, under the name a phone from before reads, so an
   *  old phone also makes a main-session chat (it was the Chat Assistant). */
  assistant: ChatParticipant;
  /** The view a new chat opens in, sent only by a computer from before
   *  2026-11-22 (its Settings named one) and honoured for it alone; a
   *  computer since sends none: every new chat opens in the sessions view. */
  defaultChatView?: ChatViewMode;
  /** What the phone's New chat chip offers for the main session in the
   *  sessions view: each provider it can run on (the one `mainSession` runs
   *  on among them), with its models and efforts. A computer from before
   *  offers none: the chip then shows `mainSession` as it is. */
  mainSessionProviders?: NewChatProviderOffer[];
  /** The saved members, as the computer would add each. */
  members: NewChatMemberOption[];
  /** Why no chat can be started now, in the computer's words. */
  unavailable?: string;
  /** When the main session runs on another CLI than the one saved in
   *  Settings (that one is not ready), the line the computer's New chat
   *  shows. */
  assistantNote?: string;
  /** Fork to new chat from the phone (src/shared/forkToNewChat.ts): what the
   *  phone needs to refuse a member with the computer's words and to make
   *  the new chat's main session as the computer does. A computer from
   *  before offers none: the phone says the computer must update. */
  fork?: ForkToNewChatOffer;
  /** Codex's Full Access and Plan mode (src/shared/chatAccessModes.ts): set
   *  by a computer that runs them, with whether each machine's program does.
   *  A computer from before sets none: the phone does not offer them. */
  cliModes?: {
    machines: Record<string, boolean>;
    /** By machine: the CLIs whose never-asking mode its program runs
     *  (Claude Code's Bypass permissions, agy's Skip permissions); a machine
     *  not listed runs none of them yet. A computer from before sends none. */
    neverAsking?: Record<string, ChatProviderKind[]>;
  };
  /** What each machine's CLIs start a new session in with that machine's own
   *  config (src/shared/cliStartDefaults.ts), by its last hello; this
   *  computer's are with each provider (NewChatProviderOffer.start). */
  cliStart?: { machines: Record<string, CliStartDefaultsByKind> };
}

/** What GET /v1/phone/new-chat?forkOf=<chat>&participantId=<member> adds to
 *  the New chat offer: the member and its chat as the server holds them. */
export interface HubPhoneForkSource {
  conversationId: string;
  title: string;
  repoPath?: string;
  /** The member (without the session a move hands over): absent when the
   *  chat no longer has it. */
  member?: ChatParticipant;
  /** The chat's main session, whose rights a member it made never goes
   *  above (memberAsItRunsNow). */
  mainSession?: ChatParticipant;
  /** The User let the member compact without asking on its own card
   *  (compactsByHerAnswer): above the main session's right. */
  herCompactionAnswer?: true;
  /** The member has a finished reply in the chat: it ran, so it has a
   *  session to copy (on its device). */
  answered: boolean;
  /** The member's last reply that ended a turn of its CLI (forkSeenReplyOf):
   *  the copy ends with that turn (forkOrigin.seen). Absent when it has
   *  none, and from a server from before. */
  seen?: ChatForkSeenReply;
}

/** PUT /v1/member-rules (owner only): the User's rules for what a member may
 *  do without asking her, as her computer's settings hold them. The server
 *  holds a cloud machine's changes to a chat's members to the same rules the
 *  app applies (src/hub/hubMachineScope.ts): it does not know her settings
 *  otherwise, and a machine's own word about them does not count. */
export interface HubMemberRules {
  version: 1;
  /** By role: whether its members manage members and roles, and the rights
   *  a member added with it starts with. */
  roles: Record<string, {
    manageRolesParticipants: ChatParticipantRequestPermission;
    requestParticipants?: ChatParticipantRequestPermission;
    requestCompaction?: ChatParticipantRequestPermission;
  }>;
  /** Saved members, as one is added to a chat. */
  presets: Record<string, {
    handle: string;
    roleConfigId: string;
    homeMachineId?: string;
    agentMode?: ChatAgentMode;
    permissions?: ChatAgentPermissions;
  }>;
  /** By machine (its id, as members carry it in `homeMachineId`): whether
   *  its program runs the CLIs' own modes as the menus set them, by the last
   *  hello it sent the computer; a machine that never greeted it is not
   *  listed. The server asks a machine listed false for no turn of a member
   *  whose mode it would run otherwise (cliModesTurnRefusal) when a phone or
   *  a machine asks; the computer refuses its own. A computer from before
   *  lists none. */
  machineCliModes?: Record<string, boolean>;
  /** By machine, as machineCliModes: the CLIs whose never-asking mode its
   *  program runs (Claude Code's Bypass permissions, agy's Skip permissions;
   *  neverAskingModesFromHello), none for one from before. A machine not
   *  listed, or a computer from before that lists none, is not held back by
   *  it. */
  machineNeverAsking?: Record<string, ChatProviderKind[]>;
  /** By machine, as machineCliModes: whether its program delivers generic
   *  file attachments (`metadata.fileAttachments`) to its members; absent
   *  from a computer from before. */
  machineFileAttachments?: Record<string, boolean>;
  /** Settings → General → New chats → "Any agent can start an Accord" is
   *  on: another member's Accord launch (app_chat_start_accord) gives its
   *  facilitator leave to ask the members, as the main session's does, never
   *  more than that member's own (src/hub/hubMachineScope/grants.ts). */
  accordFromAnySession?: true;
  /** Settings → General → New chats → "Compact without asking", as it is
   *  now: the main session on a machine compacts a member that runs
   *  elsewhere only while its compaction right with it is allow
   *  (compactionRightNow, machineMayCompact). Absent from a computer from
   *  before: the main session's stored right decides. */
  compactWithoutAsking?: boolean;
  /** Settings → General → New chats → "Manage scheduled tasks without
   *  asking" is on: a task a machine's member created without a card wakes
   *  members that run elsewhere too, as one on the computer does
   *  (machineTaskMayWake). */
  scheduleWithoutAsking?: true;
}

export const HUB_MEMBER_RULES_PATH = "/v1/member-rules";

/** PUT /v1/machine-wake (owner only): the key the hub may use to start a
 *  stopped machine, scoped in AWS to starting the User's tagged instances.
 *  The whole set: a machine left out loses its key. */
export interface HubMachineWakeRequest {
  machines: Array<{
    machineId: string;
    instanceId: string;
    region: string;
    credentials: { accessKeyId: string; secretAccessKey: string; region: string };
  }>;
}

/** What the phone shows about a machine: whether it reads the hub now, and
 *  whether the hub is waking it. */
export interface HubMachineStatus {
  machineId: string;
  name: string;
  /** When the machine last read the server's feed. */
  lastSeenAt?: string;
  /** True when the hub has work for it and has asked AWS to start it. */
  waking: boolean;
  wakeError?: string;
  /** Whether the hub holds a start key for it (the phone's Wake button). */
  canWake: boolean;
}

/** Largest request body the hub reads: a push of events, or a fragment. */
export const HUB_MAX_BODY_BYTES = 16 * 1024 * 1024;
/** Largest body of any other request (roster, push subscription). */
export const HUB_MAX_SMALL_BODY_BYTES = 256 * 1024;
/** Largest message a room forwards (live, unstored traffic). */
export const HUB_ROOM_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
/** The room closes a device's older connection with this code when a newer
 *  one takes its seat. */
export const HUB_ROOM_REPLACED_CLOSE_CODE = 4001;
/** A join with this query parameter set to "1" takes the device's seat only
 *  when it is free: a seat held by another connection of the device answers
 *  HUB_ROOM_SEAT_TAKEN_STATUS instead of replacing it. A connection that was
 *  replaced comes back this way, so two copies of one desktop do not take
 *  the seat from each other in turn. */
export const HUB_ROOM_ONLY_IF_FREE_PARAM = "onlyIfFree";
export const HUB_ROOM_SEAT_TAKEN_STATUS = 409;

/** A hub address a device may use: HTTPS, or plain HTTP only on this
 *  computer (a local test hub). Everything a device sends travels to it. */
export function isAcceptableHubUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/** Where one fragment of a body (a picture, an avatar) is uploaded and read. */
export function hubBlobFragmentPath(reference: { blobHash: string; byteLength: number; fragments: number }, index: number): string {
  return `/v1/blobs/${reference.blobHash}?bytes=${reference.byteLength}&fragments=${reference.fragments}&index=${index}`;
}

/** The WebSocket address of a hub route. */
export function hubWebSocketUrl(hubUrl: string, pathWithQuery: string): string {
  return `${hubUrl.replace(/\/+$/, "").replace(/^http/, "ws")}${pathWithQuery}`;
}
