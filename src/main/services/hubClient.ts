import { HUB_ALERTS_PATH, type HubAlertRequest, type HubAlertResult } from "../../shared/urgentAlerts";
import { BLOB_FRAGMENT_MAX_BYTES, isDeviceEventBlobReference, type DeviceEventBlobReference } from "../../shared/deviceEventBlobs";
import { HUB_MEMORY_PATH, isMemoryPostAction, type HubMemoryRequest, type MemoryResult } from "../../shared/memory";
import { HUB_CROSS_CHAT_PATH, type CrossChatDelivered, type CrossChatResult, type HubCrossChatRequest } from "../../shared/crossChat";
import { HUB_TASKS_PATH, isTaskChangeAction, type HubTasksRequest, type TaskResult } from "../../shared/tasks";
import {
  HUB_MEMBER_RULES_PATH, HUB_PLAN_USAGE_PATH, HUB_PLAN_USAGE_REFRESH_PATH, HUB_PROGRESS_PATH, hubBlobFragmentPath, hubWebSocketUrl, planUsageUpload,
  type HubComposerCatalog, type HubDevice, type HubHealth, type HubMachineWakeRequest, type HubMemberRules, type HubPhoneInvite,
  type HubPlanUsagePut, type HubPlanUsageRefresh, type HubPlanUsageResponse, type HubProgressPost, type HubRosterResponse
} from "../../shared/hubProtocol";
import type { PaperViewRequest, PlanUsageSnapshot } from "../../shared/types";
import type { MachineProgressFrame } from "../../shared/machineProgress";
import type { HubArtifactResponse, HubArtifactRevisionResponse, HubArtifactsResponse } from "../../shared/hubArtifactAnswers";
import {
  HUB_ARTIFACT_PATH,
  HUB_ARTIFACTS_PATH,
  HUB_CARDS_PATH,
  HUB_CHAT_PATH,
  HUB_CHATS_PATH,
  HUB_FEED_PATH,
  HUB_MACHINE_SETTINGS_PATH,
  HUB_ME_PATH,
  HUB_OPS_PATH,
  HUB_TURNS_PATH,
  type HubCardsResponse,
  type HubChatPage,
  type HubChatsResponse,
  type HubFeedResponse,
  type HubMachineSettings,
  type HubMachineSettingsPut,
  type HubMe,
  type HubOp,
  type HubOpsResponse,
  type HubTurnsResponse
} from "../../shared/hubOps";
import { HUB_PAPER_VIEW_PATH, saidAt } from "../../shared/paperView";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { hubProofVerifies, sha256Hex, signHubRequest, type HubSigningIdentity } from "./hubAuth";
import {
  HUB_MACHINE_CHALLENGE_PATH, HUB_MACHINE_CLAIMS_PATH, HUB_MACHINE_ENROLL_PATH, HUB_MACHINE_INVITE_REVOKE_PATH, HUB_MACHINE_INVITES_PATH,
  HUB_MACHINE_JOIN_PATH, type HubMachineClaimSettlement,
  type HubMachineEnrollRequest, type HubMachineEnrollResponse, type HubMachineInvite, type HubMachineJoinCheckResponse
} from "../../shared/machineJoin";
import {
  MACHINE_DISK_KEY_CONFIRM_PATH, MACHINE_DISK_KEY_MOVE_PATH, MACHINE_DISK_KEY_PATH, MACHINE_STARTS_CONFIRM_PATH, MACHINE_STARTS_PATH, type MachineDiskKeyConfirmRequest, type MachineDiskKeyMoveRequest,
  type MachineDiskKeyNextRequest, type MachineDiskKeyRecord, type MachineDiskKeyState, type MachineStartsResponse
} from "../../shared/machineDiskKey";


const REQUEST_TIMEOUT_MS = 30_000;
/** Writing a large page (a chat moving to the server) takes longer. */
const OPS_TIMEOUT_MS = 120_000;
/** The longest address a read goes in. Node's server takes at most 16 KiB of
 *  request line and headers together and answers 431 past it (a member's
 *  list of notes named every file of its CLI's own memory there); a longer
 *  read goes as POST, which the server takes for any memory or task action. */
const READ_ADDRESS_MAX_CHARS = 8 * 1024;
/** Fragments of one body go up and down this many at a time. One at a time,
 *  the round trips to a far server set the pace, not its bandwidth: a
 *  machine on another continent got a 1.4 GB agent setup at about 200 KB/s
 *  (QA, 2026-12-20). */
const FRAGMENTS_AT_ONCE = 6;

/** Operations longer than this go packed to a server that takes them so: a paper's whole text goes up in one round trip, not in three. */
const PACKED_FROM_BYTES = 8 * 1024;

/** The little of a WebSocket the live link uses. */
interface LiveSocket {
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onopen: (() => void) | null;
  close(): void;
  /** `ws` only: a link that stops answering pings is dead even when no
   *  close ever arrives (a laptop that slept, a changed network). */
  ping?(): void;
  terminate?(): void;
  on?(event: "pong", listener: () => void): unknown;
}
/** A live link pings this often and is given up when a ping goes unanswered. */
const LIVE_PING_MS = 25_000;
/** `ws`, not a global: Electron's Node has no WebSocket of its own. */
const WebSocketClient = require("ws") as new (url: string) => LiveSocket;

export class HubHttpError extends Error {
  constructor(readonly status: number, message: string, readonly detail: Record<string, unknown> = {}) {
    super(message);
  }
}

/** The hub or the network was not there (no answer, a timeout): nothing is
 *  known about the request, which is tried again later. */
export class HubTransientError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "HubTransientError";
  }
}

/**
 * The server at the address did not prove it is the User's (another id, or
 * not holding the key this computer learned when it set the server up): it
 * may have been replaced, say after its address was released and given to
 * someone else. Nothing is sent to it. Transient for the queues (what waits
 * keeps waiting, nothing is dropped), and said in Settings.
 */
export class HubIdentityError extends HubTransientError {
  constructor(message: string) {
    super(message);
    this.name = "HubIdentityError";
  }
}

/** How long a server that proved itself is taken at its word for reads; a
 *  request that carries the User's data asks for a fresh proof every time. */
const IDENTITY_TTL_MS = 60_000;

/** Each fragment index once, at most FRAGMENTS_AT_ONCE at a time; after a
 *  failure no new one starts, and the first failure is what is thrown. The
 *  fragments sent together share the link, so each may take as much longer
 *  as there are of them: `timeoutMs` keeps the slowest link that worked one
 *  fragment at a time working. */
async function eachFragment(count: number, work: (index: number, timeoutMs: number) => Promise<void>): Promise<void> {
  const workers = Math.min(FRAGMENTS_AT_ONCE, count);
  const timeoutMs = REQUEST_TIMEOUT_MS * workers;
  let next = 0;
  let failed: { error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    while (!failed && next < count) {
      const index = next;
      next += 1;
      try {
        await work(index, timeoutMs);
      } catch (error) {
        failed ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  if (failed) throw failed.error;
}

/** An answer's body. Its connection is free only a moment after the body ended: a request made in that very moment
 *  (a write right after the server's proof) would open another one, two or three round trips more. */
async function bodyOf<T>(response: Response): Promise<T> {
  const body = await response.json() as T;
  await new Promise((resolve) => { setImmediate(resolve); });
  return body;
}

/** A fetch that did not get an answer becomes a HubTransientError; an answer,
 *  whatever it says, is returned. */

async function reach(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    throw new HubTransientError(`The hub could not be reached: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/**
 * Talks to the User's hub as one device: signed requests, the chats as the
 * server owns them (operations, the feed, chat pages, turns, cards,
 * documents), the roster and the phone's pairing, bodies (pictures, avatars),
 * and the live word that the feed moved.
 */
export class HubClient {
  private readonly base: string;
  /** Where this client reaches the server (no trailing slash). */
  get hubUrl(): string {
    return this.base;
  }
  /** Response bytes read from the hub so far (as their length says). */
  receivedBytes = 0;

  constructor(private readonly options: {
    url: string;
    identity: () => Promise<HubSigningIdentity>;
    /** The server this computer set up: its id and its own key. Every
     *  request waits for the server at the address to prove it is that one. */
    expect?: () => Promise<{ hubId?: string; hubKey?: string } | undefined>;
    fetchImpl?: typeof fetch;
    createSocket?: (url: string) => LiveSocket;
  }) {
    this.base = options.url.replace(/\/+$/, "");
  }

  private proven?: { at: number; check: Promise<void> };
  /** As the server said last: it is asked before each write. */
  private takesPackedOps = false;

  /** The server at the address is the User's: its id, and its proof that it
   *  holds the key learned at setup. Checked once in a while, and again after
   *  a check that did not get an answer. */
  /** A fresh check already under way: writes sent together share it (each
   *  was asked after it began, so it is fresh for every one of them). */
  private freshCheck?: Promise<void>;

  private verified(fresh = false): Promise<void> {
    if (!this.options.expect) return Promise.resolve();
    if (!fresh && this.proven && Date.now() - this.proven.at < IDENTITY_TTL_MS) return this.proven.check;
    if (fresh && this.freshCheck) return this.freshCheck;
    const check = this.verifyNow();
    const entry = { at: Date.now(), check };
    this.proven = entry;
    check.catch(() => { if (this.proven === entry) this.proven = undefined; });
    if (fresh) {
      this.freshCheck = check;
      const done = () => { if (this.freshCheck === check) this.freshCheck = undefined; };
      check.then(done, done);
    }
    return check;
  }

  /** The User is confirming, with a finger say, what is written to the server next: a connection is open by then
   *  (making one takes two or three more round trips). The write still waits for a proof of its own. */
  prepareWrite(): void {
    void this.verified(true).catch(() => undefined);
  }

  private async verifyNow(): Promise<void> {
    const expected = await this.options.expect?.();
    if (!expected?.hubId && !expected?.hubKey) return;
    const challenge = randomBytes(24).toString("base64url");
    const health = await this.rawHealth(expected.hubKey ? challenge : undefined);
    const host = (() => { try { return new URL(this.base).host; } catch { return this.base; } })();
    if (expected.hubId && health.hubId !== expected.hubId) {
      throw new HubIdentityError(`The server at ${host} is no longer the one this computer was set up with (it answers as another one). Nothing was sent to it. Set the server up again in Settings → Server.`);
    }
    if (expected.hubKey && !hubProofVerifies(health, expected.hubId ?? health.hubId, expected.hubKey, challenge)) {
      throw new HubIdentityError(`The server at ${host} could not prove it is the one this computer was set up with. Nothing was sent to it. If it was set up again on purpose, set it up from this computer in Settings → Server.`);
    }
  }

  /** A request that got no answer: whatever answers next at the address
   *  proves itself again before anything is sent to it (a server that went
   *  away may come back as someone else's). */
  private async reachServer(url: string, init: RequestInit): Promise<Response> {
    try {
      return await reach(this.options.fetchImpl ?? fetch, url, init);
    } catch (error) {
      this.proven = undefined;
      throw error;
    }
  }

  private async rawHealth(challenge?: string): Promise<HubHealth> {
    const response = await reach(this.options.fetchImpl ?? fetch, `${this.base}/v1/health${challenge ? `?proof=${challenge}` : ""}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new HubHttpError(response.status, `The hub answered ${response.status}.`);
    const health = await bodyOf<HubHealth>(response);
    this.takesPackedOps = health.packedOpsSupported === true;
    return health;
  }

  private async request<T>(
    method: string, pathWithQuery: string, body?: Buffer | string, contentType?: string, timeoutMs = REQUEST_TIMEOUT_MS, cancel?: AbortSignal,
    write = method !== "GET"
  ): Promise<T> {
    // What carries the User's data (a write) goes only to a server that has
    // just proved itself; a read may rely on a proof a minute old.
    await this.verified(write);
    try {
      return await this.requestProven<T>(method, pathWithQuery, body, contentType, timeoutMs, cancel);
    } catch (error) {
      // Anything but a plain refusal (no answer, a cut answer, a server
      // error, "not on the roster"): the next request asks for proof again.
      if (!(error instanceof HubHttpError) || error.status >= 500 || error.status === 401) this.proven = undefined;
      throw error;
    }
  }

  private async requestProven<T>(method: string, pathWithQuery: string, sent: Buffer | string | undefined, contentType: string | undefined, timeoutMs: number, cancel?: AbortSignal): Promise<T> {
    const identity = await this.options.identity();
    const isPacked = pathWithQuery === HUB_OPS_PATH && this.takesPackedOps && sent !== undefined && Buffer.byteLength(sent) > PACKED_FROM_BYTES;
    const body = isPacked ? await promisify(gzip)(sent) : sent;
    const response = await this.reachServer(`${this.base}${pathWithQuery}`, {
      method,
      headers: {
        authorization: signHubRequest(identity, { method, pathWithQuery, body: body ?? "" }),
        ...(contentType ? { "content-type": contentType } : {}), ...(isPacked ? { "content-encoding": "gzip" } : {})
      },
      ...(body !== undefined ? { body } : {}),
      signal: cancel ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancel]) : AbortSignal.timeout(timeoutMs)
    });
    this.receivedBytes += Number(response.headers.get("content-length")) || 0;
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { error?: string } & Record<string, unknown>;
      throw new HubHttpError(response.status, detail.error || `The hub answered ${response.status}.`, detail);
    }
    return bodyOf<T>(response);
  }

  /** What the server says of itself, once it proved it is the User's. */
  async health(): Promise<HubHealth> {
    await this.verified();
    return this.rawHealth();
  }

  // --- the chats as the server owns them (protocol v3) ---------------------

  /** Writes operations; each is answered accepted, duplicate or rejected. */
  writeOps(ops: HubOp[]): Promise<HubOpsResponse> {
    return this.request<HubOpsResponse>("POST", HUB_OPS_PATH, JSON.stringify({ ops }), "application/json", OPS_TIMEOUT_MS);
  }

  /** What the server accepted after `after`, with what the papers it names
   *  are now (HubFeedResponse.papers), waiting up to `waitMs` for news.
   *  A HubHttpError with status 410 says it was forgotten (read the chats). */
  feed(after: number, waitMs: number, cancel?: AbortSignal): Promise<HubFeedResponse> {
    return this.request<HubFeedResponse>("GET", `${HUB_FEED_PATH}?after=${Math.max(0, Math.floor(after))}&waitMs=${Math.max(0, Math.floor(waitMs))}&papers=1`,
      undefined, undefined, waitMs + REQUEST_TIMEOUT_MS, cancel);
  }

  chats(): Promise<HubChatsResponse> {
    return this.request<HubChatsResponse>("GET", HUB_CHATS_PATH);
  }

  chatPage(conversationId: string, before?: string): Promise<HubChatPage> {
    const query = new URLSearchParams({ conversationId, ...(before ? { before } : {}) });
    return this.request<HubChatPage>("GET", `${HUB_CHAT_PATH}?${query.toString()}`);
  }

  /** A chat's documents as the server holds them, without revision bodies. */
  artifacts(conversationId: string): Promise<HubArtifactsResponse> {
    return this.request<HubArtifactsResponse>("GET", `${HUB_ARTIFACTS_PATH}?${new URLSearchParams({ conversationId }).toString()}`, undefined, undefined, OPS_TIMEOUT_MS);
  }

  /** One document; a HubHttpError with status 404 when the server has none. */
  artifact(artifactId: string): Promise<HubArtifactResponse> {
    return this.request<HubArtifactResponse>("GET", `${HUB_ARTIFACT_PATH}?${new URLSearchParams({ artifactId }).toString()}`);
  }

  /** One revision's body (a revision never changes). */
  artifactRevision(artifactId: string, versionEventId: string): Promise<HubArtifactRevisionResponse> {
    return this.request<HubArtifactRevisionResponse>("GET", `${HUB_ARTIFACT_PATH}?${new URLSearchParams({ artifactId, revision: versionEventId }).toString()}`,
      undefined, undefined, OPS_TIMEOUT_MS);
  }

  /** What the User has open of a chat's papers. */
  async paperView(request: PaperViewRequest): Promise<void> {
    await this.request<unknown>("POST", HUB_PAPER_VIEW_PATH, JSON.stringify({ ...request, at: saidAt() }), "application/json");
  }

  /** Members' memory: a read goes as GET, a change (or a message's text, or
   *  the OpenAI key) as POST (HubMemory). */
  memory<T>(request: HubMemoryRequest, cancel?: AbortSignal): Promise<MemoryResult<T>> {
    if (isMemoryPostAction(request.action)) {
      return this.request<MemoryResult<T>>("POST", HUB_MEMORY_PATH, JSON.stringify(request), "application/json", REQUEST_TIMEOUT_MS, cancel);
    }
    return this.read<MemoryResult<T>>(HUB_MEMORY_PATH, request, cancel);
  }

  /** Tasks and boards: a read goes as GET, a change as POST (HubTasks). */
  tasks<T>(request: HubTasksRequest, cancel?: AbortSignal): Promise<TaskResult<T>> {
    if (isTaskChangeAction(request.action)) {
      return this.request<TaskResult<T>>("POST", HUB_TASKS_PATH, JSON.stringify(request), "application/json", REQUEST_TIMEOUT_MS, cancel);
    }
    return this.read<TaskResult<T>>(HUB_TASKS_PATH, request, cancel);
  }

  /** A message to another chat's member, or a chat a main session starts (HubCrossChat). */
  crossChat(request: HubCrossChatRequest): Promise<CrossChatResult<CrossChatDelivered>> {
    return this.request<CrossChatResult<CrossChatDelivered>>("POST", HUB_CROSS_CHAT_PATH, JSON.stringify(request), "application/json", REQUEST_TIMEOUT_MS);
  }

  /** A memory or task read: GET with the request in the address, or POST
   *  when the address would be too long for the server (still a read). */
  private read<T>(path: string, request: object, cancel?: AbortSignal): Promise<T> {
    const text = JSON.stringify(request);
    const address = `${path}?${new URLSearchParams({ request: text }).toString()}`;
    return address.length <= READ_ADDRESS_MAX_CHARS
      ? this.request<T>("GET", address, undefined, undefined, REQUEST_TIMEOUT_MS, cancel)
      : this.request<T>("POST", path, text, "application/json", REQUEST_TIMEOUT_MS, cancel, false);
  }

  /** Urgent alerts (HubAlerts): a member's alert, the User closing one, or
   *  the owner's settings. */
  alerts<T>(request: HubAlertRequest, cancel?: AbortSignal): Promise<HubAlertResult<T>> {
    return this.request<HubAlertResult<T>>("POST", HUB_ALERTS_PATH, JSON.stringify(request), "application/json", REQUEST_TIMEOUT_MS, cancel);
  }

  waitingTurns(): Promise<HubTurnsResponse> {
    return this.request<HubTurnsResponse>("GET", HUB_TURNS_PATH);
  }

  /** Cards not settled yet, in one chat or every chat, oldest first. */
  openCards(conversationId?: string): Promise<HubCardsResponse> {
    return this.request<HubCardsResponse>("GET", `${HUB_CARDS_PATH}${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ""}`);
  }

  /** This device as the server's roster has it (a machine: its machine id). */
  me(): Promise<HubMe> {
    return this.request<HubMe>("GET", HUB_ME_PATH);
  }

  /** The owner: a machine's settings, sealed for that machine. */
  putMachineSettings(request: HubMachineSettingsPut): Promise<{ ok: boolean; updatedAt: string }> {
    return this.request("PUT", HUB_MACHINE_SETTINGS_PATH, JSON.stringify(request), "application/json", OPS_TIMEOUT_MS);
  }

  /** A machine: its own settings, unless they are no newer than `since`. */
  machineSettings(since?: string): Promise<HubMachineSettings> {
    return this.request<HubMachineSettings>("GET", `${HUB_MACHINE_SETTINGS_PATH}${since ? `?since=${encodeURIComponent(since)}` : ""}`,
      undefined, undefined, OPS_TIMEOUT_MS);
  }

  /** The owner only: the roster as the server holds it, with what each
   *  phone that paired with an invite enrolled with. */
  roster(): Promise<HubRosterResponse> {
    return this.request<HubRosterResponse>("GET", "/v1/roster");
  }

  setRoster(devices: Array<Omit<HubDevice, "addedAt">>, resolvedInviteIds?: string[]): Promise<{ devices: HubDevice[] }> {
    return this.request("PUT", "/v1/roster", JSON.stringify({ devices, ...(resolvedInviteIds ? { resolvedInviteIds } : {}) }), "application/json");
  }

  /** Registers a phone invite this desktop signed (owner only). */
  putPhoneInvite(invite: HubPhoneInvite, signature: string): Promise<{ ok: boolean; inviteId: string }> {
    return this.request("PUT", "/v1/phone-invites", JSON.stringify({ invite, signature }), "application/json");
  }

  /** Registers a Server link this desktop made (owner only); an AWS
   *  instance's invite carries the challenge it signs instead of a package. */
  putMachineInvite(invite: HubMachineInvite, signature: string, sealed: { sealedPackage: string } | { challenge: string }): Promise<{ ok: boolean; inviteId: string }> {
    return this.request("PUT", HUB_MACHINE_INVITES_PATH, JSON.stringify({ invite, signature, ...sealed }), "application/json");
  }

  /** What an AWS instance signs next (owner only). */
  setMachineChallenge(inviteId: string, challenge: string): Promise<{ ok: boolean }> {
    return this.request("PUT", HUB_MACHINE_CHALLENGE_PATH, JSON.stringify({ inviteId, challenge }), "application/json");
  }

  /** Withdraws an invite no machine claimed (owner only). */
  revokeMachineInvite(inviteId: string): Promise<{ ok: boolean }> {
    return this.request("POST", HUB_MACHINE_INVITE_REVOKE_PATH, JSON.stringify({ inviteId }), "application/json");
  }

  /** Accepts or refuses a machine that claimed one of this desktop's links (owner only). */
  settleMachineClaim(settlement: HubMachineClaimSettlement): Promise<{ ok: boolean }> {
    return this.request("PUT", HUB_MACHINE_CLAIMS_PATH, JSON.stringify(settlement), "application/json");
  }

  /** The owner's devices: virtual machines' starts that wait for a yes, and
   *  copies that tried to start (shared/machineDiskKey.ts). */
  machineStarts(): Promise<MachineStartsResponse> {
    return this.request<MachineStartsResponse>("GET", MACHINE_STARTS_PATH);
  }

  /** The owner's explicit yes to one start. */
  confirmMachineStart(requestId: string, startHash: string): Promise<{ ok: boolean }> {
    return this.request("POST", MACHINE_STARTS_CONFIRM_PATH, JSON.stringify({ requestId, startHash }), "application/json");
  }


  /** An encrypted VM's own disk key record, and its next one while a
   *  change of pass waits (the machine only). */
  machineDiskKey(): Promise<MachineDiskKeyState> {
    return this.request<MachineDiskKeyState>("GET", MACHINE_DISK_KEY_PATH);
  }

  putMachineDiskKeyNext(basedOn: number, next: MachineDiskKeyRecord): Promise<{ ok: boolean }> {
    return this.request("PUT", MACHINE_DISK_KEY_PATH, JSON.stringify({ basedOn, next } satisfies MachineDiskKeyNextRequest), "application/json");
  }

  confirmMachineDiskKey(generation: number, mac: string): Promise<{ ok: boolean }> {
    return this.request("POST", MACHINE_DISK_KEY_CONFIRM_PATH, JSON.stringify({ generation, mac } satisfies MachineDiskKeyConfirmRequest), "application/json");
  }

  /** Its owner's server moved (§11): the record the server before kept,
   *  kept on this one as it was. */
  moveMachineDiskKey(record: MachineDiskKeyRecord): Promise<{ ok: boolean }> {
    return this.request("PUT", MACHINE_DISK_KEY_MOVE_PATH, JSON.stringify({ record } satisfies MachineDiskKeyMoveRequest), "application/json");
  }

  /** The server this machine moved from forgets its record. */
  forgetMachineDiskKey(): Promise<{ ok: boolean }> {
    return this.request("DELETE", MACHINE_DISK_KEY_PATH);
  }

  /** A machine joining by a Server link, before it is on the roster: these
   *  two are not signed (the body proves the machine's key). The check runs
   *  before the machine knows the server's key; the claim only once the
   *  server proved it holds the key the link's package names. */
  checkMachineJoin(token: string): Promise<HubMachineJoinCheckResponse> {
    return this.postOpen(HUB_MACHINE_JOIN_PATH, { token });
  }

  enrollMachine(request: HubMachineEnrollRequest): Promise<HubMachineEnrollResponse> {
    return this.postOpen(HUB_MACHINE_ENROLL_PATH, request);
  }

  private async postOpen<T>(path: string, body: unknown): Promise<T> {
    await this.verified(true);
    const response = await this.reachServer(`${this.base}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { error?: string } & Record<string, unknown>;
      throw new HubHttpError(response.status, detail.error || `The hub answered ${response.status}.`, detail);
    }
    return await response.json() as T;
  }

  /** The composer's catalog the phone reads (owner only). */
  setCatalog(catalog: HubComposerCatalog): Promise<{ ok: boolean }> {
    return this.request("PUT", "/v1/catalog", JSON.stringify({ catalog }), "application/json");
  }

  /** The User's rules for members, which the server holds machines to
   *  (owner only). */
  setMemberRules(rules: HubMemberRules): Promise<{ ok: boolean }> {
    return this.request("PUT", HUB_MEMBER_RULES_PATH, JSON.stringify(rules), "application/json");
  }

  /** This desktop's members' live progress, for the phone to show while
   *  they run (held in the hub's memory only). */
  postProgress(frames: MachineProgressFrame[]): Promise<{ ok: boolean }> {
    return this.request("POST", HUB_PROGRESS_PATH, JSON.stringify({ frames } satisfies HubProgressPost), "application/json");
  }

  /** This device's plan usage of its CLI accounts (its last value only). */
  putPlanUsage(snapshots: PlanUsageSnapshot[], receipt?: HubPlanUsagePut["receipt"]): Promise<{ ok: boolean }> {
    return this.request("PUT", HUB_PLAN_USAGE_PATH, JSON.stringify(planUsageUpload(snapshots, receipt)), "application/json");
  }

  /** Every device's plan usage as the server keeps it (not for a machine). */
  planUsage(): Promise<HubPlanUsageResponse> {
    return this.request<HubPlanUsageResponse>("GET", HUB_PLAN_USAGE_PATH);
  }

  /** Asks a machine, through the server, to read one CLI's usage again. */
  requestPlanUsageRefresh(request: HubPlanUsageRefresh): Promise<{ ok: boolean; delivered?: boolean; receiptsSupported?: boolean }> {
    return this.request("POST", HUB_PLAN_USAGE_REFRESH_PATH, JSON.stringify(request), "application/json");
  }

  /** The start-only keys the hub may wake the machines with (owner only). */
  setMachineWake(machines: HubMachineWakeRequest["machines"]): Promise<{ ok: boolean; machines: number }> {
    return this.request("PUT", "/v1/machine-wake", JSON.stringify({ machines } satisfies HubMachineWakeRequest), "application/json");
  }

  /** Puts bytes on the hub as a body (a picture, an avatar) that a message
   *  or the catalog names by its reference; fragments already there are sent
   *  again harmlessly. `reference`: the bytes' name, when the caller has
   *  it already (it is not worked out again). */
  async uploadBytes(bytes: Buffer, reference: DeviceEventBlobReference = blobReferenceOf(bytes)): Promise<DeviceEventBlobReference> {
    await eachFragment(reference.fragments, async (index, timeoutMs) => {
      const part = bytes.subarray(index * BLOB_FRAGMENT_MAX_BYTES, Math.min(bytes.length, (index + 1) * BLOB_FRAGMENT_MAX_BYTES));
      await this.request("PUT", hubBlobFragmentPath(reference, index), part, "application/octet-stream", timeoutMs);
    });
    return reference;
  }

  /** Reads a blob's bytes from the hub (a picture a phone posted). */
  async downloadBytes(reference: DeviceEventBlobReference): Promise<Buffer> {
    if (!isDeviceEventBlobReference(reference)) throw new Error("Not a blob reference.");
    await this.verified();
    const identity = await this.options.identity();
    const parts: Buffer[] = new Array<Buffer>(reference.fragments);
    await eachFragment(reference.fragments, async (index, timeoutMs) => {
      const pathWithQuery = hubBlobFragmentPath(reference, index);
      const response = await this.reachServer(`${this.base}${pathWithQuery}`, {
        headers: { authorization: signHubRequest(identity, { method: "GET", pathWithQuery }) },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) throw new HubHttpError(response.status, `The hub could not give a fragment (${response.status}).`);
      parts[index] = Buffer.from(await response.arrayBuffer());
    });
    const bytes = Buffer.concat(parts);
    if (`sha256:${sha256Hex(bytes)}` !== reference.blobHash || bytes.length !== reference.byteLength) throw new Error("The hub's copy of that body does not match its name.");
    return bytes;
  }

  /**
   * Keeps a live link to the hub (it says when the feed moved, and that a
   * machine's settings changed); reconnects with backoff. Returns a function
   * that closes it for good.
   */
  live(onState?: (connected: boolean) => void, onFrame?: (frame: { type: string } & Record<string, unknown>) => void): () => void {
    let closed = false;
    let socket: LiveSocket | undefined;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const connect = async (): Promise<void> => {
      if (closed) return;
      try {
        await this.verified();
        const identity = await this.options.identity();
        const auth = signHubRequest(identity, { method: "GET", pathWithQuery: "/v1/live" });
        const url = hubWebSocketUrl(this.base, `/v1/live?auth=${encodeURIComponent(auth)}`);
        const created = this.options.createSocket?.(url) ?? new WebSocketClient(url);
        socket = created;
        let answered = true;
        created.on?.("pong", () => { answered = true; });
        created.onopen = () => {
          attempt = 0;
          onState?.(true);
          if (!created.ping) return;
          heartbeat = setInterval(() => {
            if (!answered) {
              // Gone without a close: give it up, which reconnects.
              (created.terminate ?? created.close).call(created);
              return;
            }
            answered = false;
            try { created.ping?.(); } catch { (created.terminate ?? created.close).call(created); }
          }, LIVE_PING_MS);
          heartbeat.unref?.();
        };
        created.onmessage = (event) => {
          try {
            const frame = JSON.parse(String(event.data)) as { type: string } & Record<string, unknown>;
            if (frame && typeof frame.type === "string") onFrame?.(frame);
          } catch { /* a malformed frame is ignored */ }
        };
        created.onerror = () => undefined;
        created.onclose = () => {
          if (heartbeat) clearInterval(heartbeat);
          heartbeat = undefined;
          // Gone: whatever answers when it reconnects proves itself again.
          this.proven = undefined;
          if (socket !== created) return;
          socket = undefined;
          onState?.(false);
          schedule();
        };
      } catch {
        schedule();
      }
    };
    const schedule = (): void => {
      if (closed || timer) return;
      const delay = Math.min(30_000, 1_000 * 2 ** attempt) * (0.75 + Math.random() / 2);
      attempt = Math.min(attempt + 1, 6);
      timer = setTimeout(() => {
        timer = undefined;
        void connect();
      }, delay);
      timer.unref?.();
    };
    void connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (heartbeat) clearInterval(heartbeat);
      socket?.close();
    };
  }
}

/** The name bytes are kept under on the User's server: their content, so a
 *  device names a picture in its message before (and whether or not) the
 *  bytes were put there, and every device names the same bytes alike. */
export function blobReferenceOf(bytes: Buffer): DeviceEventBlobReference {
  return {
    type: "device.event.blob",
    blobHash: `sha256:${sha256Hex(bytes)}`,
    byteLength: bytes.length,
    fragments: Math.max(1, Math.ceil(bytes.length / BLOB_FRAGMENT_MAX_BYTES))
  };
}
