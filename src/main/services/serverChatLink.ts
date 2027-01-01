import { URGENT_ALERT_SERVER_TOO_OLD, type HubAlertRequest, type HubAlertResult } from "../../shared/urgentAlerts";
import { accordClosedLaunchId } from "../../shared/accordProgress";
import { papersAnsweredIn } from "../../shared/chatComments";
import { HubClient, HubIdentityError, HubHttpError } from "./hubClient";
import { HubOpsClient, HUB_FEED_CURSOR_KEY, type HubOpOutcome } from "./hubOpsClient";
import { chatImportOps, newOpId, type ChatServerLink, type ChatServerQueue } from "./chatServerOps";
import type { HubSigningIdentity } from "./hubAuth";
import type { StorageService } from "./storage";
import type { ChatService } from "./chat";
import type { ArtifactClient, ArtifactServerLink, ArtifactWriteOutcome } from "./artifactClient";
import { HUB_OP_MAX_BYTES, type HubArtifactImportRows, type HubFeedEntry, type HubOp, type HubTurn } from "../../shared/hubOps";
import type { ChatMessage, Conversation } from "../../shared/types";
import { isMemoryChangeAction, type HubMemoryRequest, type MemoryResult } from "../../shared/memory";
import type { CrossChatDelivered, CrossChatResult, HubCrossChatRequest } from "../../shared/crossChat";
import { isTaskChangeAction, type HubTasksRequest, type TaskResult } from "../../shared/tasks";
import type { MemoryMirror } from "./memoryMirror";
import { announceTaskCards } from "./taskCardsReady";
import { ServerCopies, memoryCopy, type CopyLink, type CopyServer, type ServerCopy } from "./serverCopies/serverCopies";
import type { BackgroundFailures } from "./backgroundFailures";

/** Messages in one page of a chat moving to the server (well under the
 *  server's limit for one operation). */
const IMPORT_PAGE_BYTES = Math.floor(HUB_OP_MAX_BYTES * 0.8);
/** A document action a request is already carrying when its writer stops
 *  waiting gets this much longer for that request's answer. */
const ARTIFACT_IN_FLIGHT_WAIT_MS = 10_000;
/** A machine looks this often whether it has read the server yet, before it
 *  drops what it kept for the old order. */
const LEGACY_DROP_CHECK_MS = 30_000;
/** How long a picture put on the server is taken to be there without
 *  putting it again: well under the day the server keeps a body nothing
 *  names yet (a message deleted since may have let it go). */
const PICTURE_PUT_REMEMBERED_MS = 10 * 60_000;
/** What members ask of memory (the rest is the owner's, for the copy and Settings). */
const MEMBER_MEMORY_ACTIONS = new Set<string>(["index", "tags", "search", "read", "write", "archive", "skills"]);
/** What waits while the computer's copy of the notes is put on a server:
 *  members' requests, and what the CLIs remember (which would stand beside a
 *  note about to arrive). */
const WAITS_FOR_MEMORY_MOVE = new Set<string>([...MEMBER_MEMORY_ACTIONS, "cli-sync", "cli-sync-unmatched"]);

/**
 * The computer's (or a machine's) link to the User's server, which owns every
 * chat (agreements Д1–Д13): its own server when she has one, otherwise the same
 * server run inside the app (Д6). Saves become operations sent in order; what
 * the server accepted comes back from its feed; members' turns wait for it.
 * The first time, the computer moves its chats to the server (5.7).
 */
export class ServerChatLink {
  private client?: HubClient;
  private ops?: HubOpsClient;
  private embedded?: { url: string; close(): Promise<void> };
  /** Her own server as her settings named it when this link started. */
  private linkedAs?: { hubId?: string; hubKey?: string };
  /** When this link last started (what was queued before belongs to an
   *  earlier one). */
  private startedAt?: string;
  /** Writes and reads wait until the chats were moved (the first time). */
  private ready = false;
  /** Set as stop() begins, before anything it awaits: what an earlier
   *  start still does (moving the chats) stops there, and never marks the
   *  link ready after the stop (linked). */
  private stopping = false;
  private deviceIdValue = "";
  private machineNames = new Map<string, string>();
  private starting?: Promise<void>;
  private unreachable?: number;
  /** Chats whose documents this computer could not move yet (the server
   *  refused a page): its copy of them is kept, never replaced by the
   *  server's, until they move. */
  private readonly pendingArtifactMoves = new Set<string>();
  /** The computer has not yet read which of its chats' documents are on the
   *  server: until it has, no chat's documents are replaced by the server's. */
  private artifactMovesUnknown = false;
  /** Documents moved or read again later, after a first try failed. */
  private documentsRetry?: Promise<void>;
  /** Pictures this link put on its server lately, by content, with when: a
   *  batch read again or tried again does not send them again. */
  private readonly picturesPut = new Map<string, number>();
  private hubFileAttachmentsSupported?: { client: HubClient; supported: boolean };
  /** The one-time drop of what this device kept for the old order of signed
   *  events, under way (stopped by stop()). */
  private legacyDrop?: { abort: AbortController; done: Promise<void> };

  constructor(private readonly options: {
    storage: StorageService;
    chat: ChatService;
    /** True while this device goes down (a machine draining, closed, or
     *  stopped by another of its programs): the feed is not read then, so
     *  nothing it would turn down counts as taken on the server. */
    readPaused?: () => boolean;
    identity: () => Promise<HubSigningIdentity & { publicKeyDerBase64: string }>;
    /** The User's own server, when she set one up. */
    hubConfig: () => Promise<{ url: string; hubId?: string; hubKey?: string } | undefined>;
    /** The server inside the app, started when she has no server of her own
     *  (the computer only; a machine always has hers). */
    startEmbedded?: (owner: { deviceId: string; publicKeyDerBase64: string }) => Promise<{ url: string; close(): Promise<void> }>;
    machineNames: () => Promise<Array<{ id: string; name: string }>>;
    /** Whether this device moves its chats to the server (the computer, not a machine). */
    movesChats: boolean;
    /** This device's documents: written through the server, its copy kept
     *  from the server's feed (and moved there with the chats, one time). */
    artifacts?: ArtifactClient;
    /** The computer's copy of members' notes, moved with the chats to a
     *  server this computer links to for the first time. */
    memoryMirror?: MemoryMirror;
    /** The computer's copies of the board and of the settings only the
     *  server keeps, moved with the chats too (shared/serverMove.ts). */
    copies?: ServerCopy[];
    /** Told of the sending and reading loops' attempts (error reports, on
     *  the desktop only). */
    failures?: BackgroundFailures;
    log: (event: string, payload: Record<string, unknown>) => void;
  }) {}

  /** The computer's copies of what only the server keeps (the computer only). */
  private copiesValue?: ServerCopies;
  private get copies(): ServerCopies {
    this.copiesValue ??= new ServerCopies(this.options.movesChats ? [
      ...(this.options.memoryMirror ? [memoryCopy(this.options.memoryMirror)] : []), ...(this.options.copies ?? [])
    ] : [], this.options.log);
    return this.copiesValue;
  }
  /** The server's id, as the link it was asked through had it. */
  private serverIdOf?: { client: HubClient; id: string };

  /** The link as documents use it. */
  private artifactLink(): ArtifactServerLink {
    return {
      deviceId: () => this.deviceIdValue,
      write: (op, waitMs) => this.writeArtifact(op, waitMs),
      applied: async (seq, timeoutMs) => this.ops ? this.ops.waitApplied(seq, timeoutMs) : false,
      isSending: async (kind, conversationId) => await this.ops?.isSending(kind, conversationId) ?? false,
      conversationArtifacts: async (conversationId) => (await this.requireClient().artifacts(conversationId)).artifacts,
      // A document the server does not have is said so in an answer; a
      // request that failed (a server without this route answers 404) is an
      // error, tried again, and never taken to mean the document is gone.
      artifact: async (artifactId) => (await this.requireClient().artifact(artifactId)).artifact,
      revision: async (artifactId, versionEventId) => (await this.requireClient().artifactRevision(artifactId, versionEventId)).revision,
      view: (request) => this.requireClient().paperView(request)
    };
  }

  /**
   * One request to members' memory, which only the server keeps (no copy on
   * this device). A request that did not get an answer says so: it never
   * reads as "there is no memory".
   */
  async memory<T>(request: HubMemoryRequest, cancel?: AbortSignal): Promise<MemoryResult<T>> {
    const client = this.client;
    if (!client) {
      return { ok: false, error: { code: "server_unavailable", message: "This device is not linked to your server yet, so memory was not read or changed. It does not mean there is no memory." } };
    }
    // While the computer's copy is still being put on a server it links to
    // for the first time, members wait: a note they wrote meanwhile would
    // stand beside the one about to arrive.
    if (this.copies.has("memory") && WAITS_FOR_MEMORY_MOVE.has(request.action) && (!this.ready || this.copies.isMoving("memory"))) {
      return { ok: false, error: { code: "server_unavailable", message: "Memory is moving to your server (or this link is still starting); try again in a minute. It does not mean there is no memory." } };
    }
    return this.memoryVia<T>(client, request, cancel);
  }

  /**
   * One request to tasks and boards, which only the server keeps. A request
   * that did not get an answer says so: it never reads as "there are no tasks".
   */
  async tasks<T>(request: HubTasksRequest, cancel?: AbortSignal): Promise<TaskResult<T>> {
    const client = this.client;
    if (!client) {
      return { ok: false, error: { code: "server_unavailable", message: "This device is not linked to your server yet, so tasks were not read or changed. It does not mean there are none." } };
    }
    // While the computer's copy of the board is put on a server, members wait
    // (as for memory): a task made meanwhile would stand beside one about to arrive.
    if ("participantId" in request && request.participantId && this.copies.isMoving("tasks")) {
      return { ok: false, error: { code: "server_unavailable", message: "Tasks are moving to your server; try again in a minute. It does not mean there are none." } };
    }
    return this.tasksVia<T>(client, request, cancel);
  }

  private async tasksVia<T>(client: HubClient, request: HubTasksRequest, cancel?: AbortSignal): Promise<TaskResult<T>> {
    try {
      return await client.tasks<T>(request, cancel);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log("server.tasks.failed", { action: request.action, status: error instanceof HubHttpError ? error.status : undefined, message: message.slice(0, 300) });
      if (error instanceof HubHttpError && error.status === 404) {
        return { ok: false, error: { code: "server_unavailable", message: "Your server is older than this app and keeps no tasks yet; it will once it updates." } };
      }
      const why = message.slice(0, 200);
      return { ok: false, error: { code: "server_unavailable", message: isTaskChangeAction(request.action)
        ? `Your server did not confirm this change (${why}). It may still have reached it: read the task again before trying again.`
        : `Your server could not be reached (${why}), so tasks were not read. It does not mean there are none.` } };
    }
  }

  /** A message to another chat's member, or a chat a main session starts:
   *  only the server writes them. */
  async crossChat(request: HubCrossChatRequest): Promise<CrossChatResult<CrossChatDelivered>> {
    const client = this.client;
    if (!client) return { ok: false, error: { code: "server_unavailable", message: "This device is not linked to your server yet, so nothing was sent." } };
    try {
      return await client.crossChat(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log("server.cross-chat.failed", { action: request.action, status: error instanceof HubHttpError ? error.status : undefined, message: message.slice(0, 300) });
      if (error instanceof HubHttpError && error.status === 404) {
        return { ok: false, error: { code: "not_delivered", message: "Your server is older than this app and does not carry messages between chats yet; it will once it updates. Nothing was sent." } };
      }
      return { ok: false, error: { code: "server_unavailable", message: `Your server did not confirm it (${message.slice(0, 200)}). It may still have reached it: send it again with the same requestId, it is not written twice.` } };
    }
  }

  /** The id of the server this device is linked to, once the link is up
   *  (asked of the server once per link). */
  async serverId(): Promise<string | undefined> {
    const client = this.client;
    if (!client || !this.ready) return undefined;
    if (this.serverIdOf?.client === client) return this.serverIdOf.id;
    const id = (await client.health()).hubId;
    if (this.client === client && id) this.serverIdOf = { client, id };
    return id || undefined;
  }

  /**
   * One request about urgent alerts (HubAlerts), which only the server
   * carries. A request without an answer says so; it never reads as sent.
   */
  async alerts<T>(request: HubAlertRequest, cancel?: AbortSignal): Promise<HubAlertResult<T>> {
    const client = this.client;
    if (!client) {
      return { ok: false, error: { code: "server_unavailable", message: "This device is not linked to the server yet." } };
    }
    return this.alertsVia<T>(client, request, cancel);
  }

  private async alertsVia<T>(client: HubClient, request: HubAlertRequest, cancel?: AbortSignal): Promise<HubAlertResult<T>> {
    try {
      return await client.alerts<T>(request, cancel);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log("server.alerts.failed", { action: request.action, status: error instanceof HubHttpError ? error.status : undefined, message: message.slice(0, 300) });
      if (error instanceof HubHttpError && error.status === 404) {
        return { ok: false, error: { code: "server_unavailable", message: URGENT_ALERT_SERVER_TOO_OLD } };
      }
      return { ok: false, error: { code: "server_unavailable", message: `The server could not be reached (${message.slice(0, 200)}).` } };
    }
  }

  /** The computer's copies read and write through the link they started
   *  on, never through one started after it. */
  private copyLink(client: HubClient, mine = () => this.client === client, server: CopyServer = { url: client.hubUrl, ...this.linkedAs }): CopyLink {
    const ended = { ok: false as const, error: { code: "server_unavailable" as const, message: "The link to that server ended." } };
    return {
      server,
      reach: (other) => this.copyLink(new HubClient({ url: other.url, identity: this.options.identity, expect: async () => ({ hubId: other.hubId, hubKey: other.hubKey }) }), () => true, other),
      memory: <T>(request: HubMemoryRequest, cancel?: AbortSignal) => mine() ? this.memoryVia<T>(client, request, cancel) : Promise.resolve(ended),
      tasks: <T>(request: HubTasksRequest) => mine() ? this.tasksVia<T>(client, request) : Promise.resolve(ended),
      alerts: <T>(request: HubAlertRequest) => mine() ? this.alertsVia<T>(client, request) : Promise.resolve(ended)
    };
  }

  private async memoryVia<T>(client: HubClient, request: HubMemoryRequest, cancel?: AbortSignal): Promise<MemoryResult<T>> {
    try {
      return await client.memory<T>(request, cancel);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log("server.memory.failed", { action: request.action, status: error instanceof HubHttpError ? error.status : undefined, message: message.slice(0, 300) });
      if (error instanceof HubHttpError && error.status === 404) {
        return { ok: false, error: { code: "server_unavailable", message: "Your server is older than this app and keeps no members' memory yet; it will once it updates." } };
      }
      const why = message.slice(0, 200);
      return { ok: false, error: { code: "server_unavailable", message: request.action === "delete"
        ? `Your server did not confirm the deletion (${why}). Open the list again to see whether the note is still there.`
        : request.action === "semantic-key"
          ? `Your server did not confirm the key (${why}). Open Settings again to see whether it was saved.`
        : isMemoryChangeAction(request.action)
          ? `Your server did not confirm this change (${why}). It may still have reached it: read the note again before trying again.`
          : `Your server could not be reached (${why}), so memory was not read. It does not mean there is no memory.` } };
    }
  }

  private requireClient(): HubClient {
    if (!this.client) throw new Error("This device is not linked to a server.");
    return this.client;
  }

  /**
   * One document action: queued in order with this device's other writes
   * and sent; its answer is awaited up to `waitMs`. Then it is taken back if
   * nothing sent it yet, or given a little longer if a request carries it;
   * an action taken back is never sent later (Д13: a change is shown done
   * only when the server took it).
   */
  private async writeArtifact(op: HubOp, waitMs: number): Promise<ArtifactWriteOutcome> {
    const first = this.requireOps();
    await first.enqueue([op]);
    const answer = await answerWithin(first, op.opId, waitMs);
    if (answer) return answer;
    for (let round = 0; round < 2; round += 1) {
      const ops = this.ops;
      if (!ops) break;
      const taken = await ops.withdraw(op.opId);
      if (taken.status === "answered") return taken.outcome;
      if (taken.status === "withdrawn") return { status: "unconfirmed", reason: await this.unconfirmedReason(taken.attempted) };
      if (taken.status === "missing") break;
      const late = await answerWithin(ops, op.opId, ARTIFACT_IN_FLIGHT_WAIT_MS);
      if (late) return late;
    }
    return { status: "unconfirmed", reason: await this.unconfirmedReason(true) };
  }

  private async unconfirmedReason(attempted: boolean): Promise<string> {
    const status = await this.ops?.status().catch(() => undefined);
    const why = status?.lastError ? ` (${status.lastError})` : "";
    if (attempted) {
      return `Your server did not confirm this change${why}. It may still have reached it: read the paper again before trying again.`;
    }
    if (!this.ready) {
      return "Your server is not ready on this device yet (chats and papers are still moving to it), so nothing was changed. Try again in a minute.";
    }
    return `Your server could not be reached${why}, so nothing was changed. Try again when it is back.`;
  }

  private async putPictures(ops: HubOp[], client: HubClient): Promise<boolean> {
    if (this.embedded) return false;
    const hasFiles = ops.some((op) => (op.kind === "message.create" ? [op.message] : op.kind === "chat.import" ? op.messages : [])
      .some((message) => Array.isArray(message.metadata?.fileAttachments) && message.metadata.fileAttachments.length > 0));
    if (hasFiles) {
      const supported = await this.confirmHubFileSupport(client);
      if (supported === false) throw new Error("Your server runs an older program that cannot store attached files yet. Update your server in Settings and try again.");
      if (supported === undefined) throw new Error("Your server could not be reached to confirm it keeps attached files. Try again when it is back.");
    }
    let put = false;
    const now = Date.now();
    for (const [blobHash, at] of this.picturesPut) {
      if (now - at > PICTURE_PUT_REMEMBERED_MS) this.picturesPut.delete(blobHash);
    }
    await this.options.chat.putServerPictures(ops, async (reference, bytes) => {
      try { await client.uploadBytes(bytes, reference); } catch (error) {
        throw new Error(`An attachment could not be put on your server: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.picturesPut.set(reference.blobHash, Date.now());
      put = true;
    }, (blobHash) => this.picturesPut.has(blobHash));
    return put;
  }

  private async confirmHubFileSupport(client: HubClient, timeoutMs?: number): Promise<boolean | undefined> {
    if (this.hubFileAttachmentsSupported?.client === client && this.hubFileAttachmentsSupported.supported) return true;
    const probe = client.health().catch(() => undefined);
    const health = timeoutMs
      ? await Promise.race([probe, new Promise<undefined>((resolve) => { const t = setTimeout(() => resolve(undefined), timeoutMs); t.unref?.(); })])
      : await probe;
    if (!health) return undefined;
    const supported = health.fileAttachmentsSupported === true;
    if (supported && this.client === client) this.hubFileAttachmentsSupported = { client, supported: true };
    return supported;
  }

  /** The statements that queue operations with a local save (alsoCommit),
   *  in this device's own database: a save that began before the link
   *  stopped still commits with them, and they go at the next start. */
  private queueSql(ops: HubOp[], condition?: string): string {
    return this.options.storage.hubClientOps().insertSql(ops, new Date().toISOString(), condition);
  }

  /** Where the chats queue what they change while no link stands (the app
   *  quitting, or between two links): sent by the next one that starts. */
  private parkedQueue(): ChatServerQueue {
    return {
      deviceId: () => this.deviceIdValue,
      queueSql: (ops, condition) => this.queueSql(ops, condition),
      enqueue: (ops) => this.options.storage.hubClientOps().enqueue(ops, new Date().toISOString())
    };
  }

  /** The link as ChatService uses it. */
  private chatLink(): ChatServerLink {
    return {
      deviceId: () => this.deviceIdValue,
      queueSql: (ops, condition) => this.queueSql(ops, condition),
      // A Stop, a claim or a turn's end sent through a link that has stopped
      // fails, as before: the parked queue takes the chats' own changes.
      enqueue: (ops) => this.requireOps().enqueue(ops),
      nudge: () => this.ops?.nudge(),
      messageAccepted: async (conversationId, messageId, signal) => {
        const row = await this.options.storage.hubClientOps().forMessage(conversationId, messageId);
        if (!row) return undefined;
        const outcome = await this.requireOps().waitFor(row.opId, signal);
        return outcome.status === "accepted" ? { status: "accepted", seq: outcome.seq } : outcome;
      },
      opAnswered: (opId, signal) => this.requireOps().waitFor(opId, signal),
      withdraw: (opId) => this.requireOps().withdraw(opId),
      waitingTurns: async () => {
        if (!this.ready || !this.client) return { requested: [], claimed: [] };
        const answer = await this.client.waitingTurns();
        // A turn whose end this device wrote and has not sent yet (it stopped
        // right after) is not one it left behind.
        const claimed: HubTurn[] = [];
        for (const turn of answer.claimed ?? []) {
          const queued = await this.options.storage.hubClientOps().forConversation(turn.conversationId);
          if (!queued.some((row) => row.op.kind === "turn.finish" && row.op.runId === turn.runId)) claimed.push(turn);
        }
        return { requested: answer.turns, claimed };
      },
      machineName: (machineId) => this.machineNames.get(machineId),
      settleMoved: (conversationId) => this.requireOps().settleMoved(conversationId),
      openCards: async (conversationId) => {
        if (!this.ready || !this.client) return undefined;
        return this.client.openCards(conversationId);
      },
      readThrough: async (seq, timeoutMs) => this.ops ? this.ops.waitApplied(seq, timeoutMs) : false,
      cardSettleQueued: async (conversationId, cardId) => (await this.options.storage.hubClientOps().forConversation(conversationId))
        .some((row) => row.op.kind === "card.settle" && row.op.cardId === cardId),
      fileAttachmentsSupported: async () => this.embedded ? true : (this.client ? this.confirmHubFileSupport(this.client, 2_500) : undefined)
    };
  }

  private requireOps(): HubOpsClient {
    if (!this.ops) throw new Error("This device is not linked to a server.");
    return this.ops;
  }

  start(): Promise<void> {
    this.starting ??= this.startNow().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async startNow(): Promise<void> {
    this.stopping = false;
    this.ready = false;
    this.startedAt = new Date().toISOString();
    this.artifactMovesUnknown = this.options.movesChats && Boolean(this.options.artifacts);
    const identity = await this.options.identity();
    this.deviceIdValue = (identity as { originId?: string }).originId ?? "";
    await this.refreshMachineNames();
    const own = await this.options.hubConfig();
    this.linkedAs = own?.url ? { hubId: own.hubId, hubKey: own.hubKey } : undefined;
    let url = own?.url;
    if (!url) {
      if (!this.options.startEmbedded) throw new Error("This device has no server to link to.");
      this.embedded ??= await this.options.startEmbedded({ deviceId: this.deviceIdValue, publicKeyDerBase64: identity.publicKeyDerBase64 });
      url = this.embedded.url;
    }
    // The server this computer set up proves it is that one before anything
    // goes to it (the one inside the app answers only here).
    const client = new HubClient({
      url, identity: this.options.identity,
      ...(own?.url ? { expect: async () => {
        const current = await this.options.hubConfig();
        return current ? { hubId: current.hubId, hubKey: current.hubKey } : undefined;
      } } : {})
    });
    this.client = client;
    this.picturesPut.clear();
    const hub = this.options.storage.hub();
    this.ops = new HubOpsClient({
      store: this.options.storage.hubClientOps(),
      cursor: { get: () => hub.clientState(HUB_FEED_CURSOR_KEY), set: (value) => hub.setClientState(HUB_FEED_CURSOR_KEY, value) },
      client: () => this.ready ? this.client : undefined,
      apply: (entries: HubFeedEntry[]) => this.applyEntries(entries),
      resync: () => this.resync(),
      onBack: () => this.readStatuses(),
      readPaused: () => this.feedPauses > 0 || this.options.readPaused?.() === true,
      beforeSend: (ops, sendingTo) => this.putPictures(ops, sendingTo),
      onAnswered: (row, outcome: HubOpOutcome) => {
        if (outcome.status === "rejected") this.options.log("chat.server.op-rejected", { opId: row.opId, kind: row.kind, conversationId: row.conversationId, reason: outcome.reason });
        // A User's message the server refused says so, with its reason (Д3).
        if (outcome.status === "rejected" && row.kind === "message.create" && row.messageId) {
          void this.options.chat.markMessageRefused(row.conversationId, row.messageId, outcome.reason).catch(() => undefined);
        }
        this.options.chat.noteServerOpAnswered(row.op, outcome);
      },
      ...(this.options.failures ? { failures: this.options.failures } : {}),
      log: this.options.log
    });
    // A document action left queued by a run of this device that ended has
    // nobody waiting for its answer: it is never sent (Д13).
    const stale = await this.options.storage.hubClientOps().withdrawKinds("artifact.").catch(() => 0);
    if (stale) this.options.log("artifact.server.withdrawn-at-start", { ops: stale });
    // Installed before the move, so nothing written meanwhile is lost: it is
    // queued here and sent once the chats are on the server.
    this.options.chat.setServerLink(this.chatLink());
    this.options.chat.setServerChatReader((conversationId) => this.readChat(conversationId));
    this.options.artifacts?.setServerLink(this.artifactLink());
    const ops = this.ops;
    ops.onStatusChanged(() => {
      void ops.status().then((status) => {
        const back = this.unreachable !== undefined && status.unreachableSince === undefined;
        this.unreachable = status.unreachableSince;
        // Back after the server could not be reached: turns asked meanwhile
        // (or left taken) are taken up, cards answered meanwhile are
        // applied, and cards raised meanwhile go up.
        if (back && this.ready) {
          void this.options.chat.resumeServerTurns().catch(this.failed("chat.server.resume-error"));
          void this.options.chat.resumeServerCards({ messages: false }).catch(this.failed("chat.server.cards-resume-error"));
        }
      });
    });
    this.ops.start();
    this.options.log("chat.server.link-started", { embedded: !own, url: own ? url : "loopback" });
    void this.prepare(client).catch(this.failed("chat.server.prepare-error"));
  }

  private failed(event: string): (error: unknown) => void {
    return (error) => this.options.log(event, { message: error instanceof Error ? error.message : String(error) });
  }

  /** Whether `client` is still this link's, and the link is not stopping. */
  private linked(client: HubClient): boolean {
    return this.client === client && !this.stopping;
  }

  /** Moves the chats (once), then lets writes and the feed through. */
  private async prepare(client: HubClient): Promise<void> {
    // A link that was stopped (the app quits, or the User changed her
    // server) tries no more: its retries never move chats to the server it
    // left, and never keep the process alive (2026-12-02: a stopped link
    // went on retrying for good).
    for (let attempt = 1; ; attempt += 1) {
      if (!this.linked(client)) return;
      try {
        if (this.options.movesChats) await this.moveChats(client);
        this.identityProblem = undefined;
        break;
      } catch (error) {
        if (!this.linked(client)) return;
        // A server that is not the User's is said in Settings, not only logged.
        this.identityProblem = error instanceof HubIdentityError ? { message: error.message, since: this.identityProblem?.since ?? Date.now() } : undefined;
        this.options.log("chat.server.move-failed", { attempt, message: error instanceof Error ? error.message : String(error) });
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 2_000 * 2 ** Math.min(5, attempt))).unref?.());
      }
    }
    if (!this.linked(client)) return;
    // Documents are moved (the computer) and read (every device) before
    // writes and the feed go through. A failure here (a lost connection, a
    // server not updated yet) never holds the chats back: it is tried again
    // in the background, and documents not moved meanwhile stay here as they
    // are, never replaced by the server's copy.
    const prepared = await this.prepareDocuments(client).catch((error) => {
      this.options.log("artifact.server.prepare-failed", { message: error instanceof Error ? error.message : String(error) });
      return false;
    });
    if (!this.linked(client)) return;
    if (!prepared) this.retryDocuments(client);
    await this.copies.noteMoves(async () => (await client.health()).hubId);
    if (!this.linked(client)) return;
    this.ready = true;
    this.ops?.nudge();
    this.ops?.wakeReader();
    this.dropLegacyTables();
    this.copies.keep(this.copyLink(client), async () => (await client.health()).hubId, () => this.linked(client));
    this.readStatuses();
    await this.options.chat.resumeServerTurns().catch(this.failed("chat.server.resume-error"));
    await this.options.chat.resumeServerCards().catch(this.failed("chat.server.cards-resume-error"));
    void announceTaskCards(() => this.tasksVia(client, { action: "cards-ready" }), () => this.linked(client), this.options.log).catch(() => undefined);
  }

  /** The copies' last read and leave, through a link proven as the server
   *  this one started with: on a move her settings already name the next
   *  one, and the chats' own link refuses the one she leaves. */
  private leavingLink(client: HubClient): CopyLink {
    const link = this.copyLink(client);
    return this.linkedAs ? link.reach(link.server) : link;
  }

  /** Whether the computer moves to another server (not quitting, not
   *  updating this one): its settings name another server now. */
  private async leavingServer(): Promise<boolean> {
    const current = this.copies.hubId;
    if (!current) return false;
    // Only settings that name another server are a move: none, or settings
    // not read right, never are (the app never goes back to its own server).
    const next = await this.options.hubConfig().catch(() => undefined);
    return Boolean(next?.url && next.hubId && next.hubId !== current);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    // The copies read this server a last time; on a move to another server
    // they leave it (its Telegram bot stops reading there).
    const link = this.client && this.options.movesChats ? this.leavingLink(this.client) : undefined;
    await this.copies.lastRead(link);
    if (link && await this.leavingServer()) await this.copies.leave(link);
    this.copies.stop();
    this.ready = false;
    const legacy = this.legacyDrop;
    legacy?.abort.abort();
    await legacy?.done;
    await this.ops?.stop();
    // What the chats change from here on (a member's reply that ends while
    // the app quits) still queues, and goes at the next start.
    this.options.chat.setServerLink(undefined, this.deviceIdValue ? this.parkedQueue() : undefined);
    this.options.chat.setServerChatReader(undefined);
    this.options.artifacts?.setServerLink(undefined);
    this.ops = undefined;
    this.client = undefined;
    await this.embedded?.close();
    this.embedded = undefined;
  }

  /**
   * What this device kept for the order of signed events before the User's
   * server owned the chats (agreement Д7) goes, once, in the background: on
   * the computer once its chats are on the server (the move above finished),
   * on a machine once it has read the server (its place in the feed is
   * kept). Nothing reads any of it any more; a stop interrupts it and the
   * next start carries on.
   */
  private dropLegacyTables(): void {
    if (this.legacyDrop) return;
    const abort = new AbortController();
    const hub = this.options.storage.hub();
    const done = (async () => {
      while (!abort.signal.aborted && !this.options.movesChats && await hub.clientState(HUB_FEED_CURSOR_KEY) === undefined) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, LEGACY_DROP_CHECK_MS);
          timer.unref?.();
          abort.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
      if (abort.signal.aborted) return;
      await this.options.storage.dropLegacyEventTables({ keepBodies: false, signal: abort.signal, log: this.options.log });
    })().catch(this.failed("storage.legacy-tables.error")).finally(() => {
      if (this.legacyDrop?.abort === abort) this.legacyDrop = undefined;
    });
    this.legacyDrop = { abort, done };
  }

  async refreshMachineNames(): Promise<void> {
    this.machineNames = new Map((await this.options.machineNames()).map((machine) => [machine.id, machine.name]));
  }

  /** Holders of pauseFeed: while any holds it, the feed is not read. */
  private feedPauses = 0;

  /** Stops reading the server's feed until the returned resume is called (a
   *  machine stopping), once a batch being applied is done; holds from
   *  before the link starts too. What the server places meanwhile stays
   *  unread there, so the server starts the machine again for it. */
  async pauseFeed(): Promise<() => void> {
    this.feedPauses += 1;
    let resumed = false;
    const resume = (): void => {
      if (resumed) return;
      resumed = true;
      this.feedPauses -= 1;
      if (this.feedPauses === 0) this.ops?.wakeReader();
    };
    await this.ops?.quiesceReading();
    return resume;
  }

  /** Whether writes reach the server now (undefined: not linked). */
  reachable(): boolean | undefined {
    if (!this.ops) return undefined;
    return this.unreachable === undefined;
  }

  /** Why the chats could not move: the server at the address is not the
   *  User's (HubIdentityError). */
  private identityProblem?: { message: string; since: number };

  async status(): Promise<{ queued: number; unreachableSince?: number; lastError?: string; ready: boolean } | undefined> {
    if (!this.ops) return undefined;
    const status = await this.ops.status();
    if (this.identityProblem) return { ...status, unreachableSince: status.unreachableSince ?? this.identityProblem.since, lastError: this.identityProblem.message, ready: this.ready };
    return { ...status, ready: this.ready };
  }

  /** Waits until nothing this device queued is left unsent, at most
   *  `timeoutMs`; resolves with how many are left (undefined: no link). */
  async waitUntilSent(timeoutMs: number): Promise<number | undefined> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const queued = (await this.status().catch(() => undefined))?.queued;
      if (queued === undefined || queued === 0 || Date.now() >= deadline) return queued;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async failures(): Promise<ReturnType<ReturnType<StorageService["hubClientOps"]>["failures"]>> {
    return this.options.storage.hubClientOps().failures();
  }

  /** A chat whole, as the server holds it. */
  private async readChat(conversationId: string): Promise<{ conversation: Conversation; turns: HubTurn[] } | undefined> {
    const client = this.client;
    if (!client) return undefined;
    let page;
    try {
      page = await client.chatPage(conversationId);
    } catch (error) {
      if (error instanceof HubHttpError && error.status === 404) return undefined;
      throw error;
    }
    const messages: ChatMessage[] = [...page.messages];
    const turns: HubTurn[] = [...page.turns];
    while (page.more && messages.length > 0) {
      page = await client.chatPage(conversationId, messages[0].id);
      messages.unshift(...page.messages);
      turns.push(...page.turns);
    }
    return {
      conversation: {
        id: conversationId,
        title: page.conversation.title,
        kind: "chat",
        createdAt: page.conversation.createdAt,
        updatedAt: page.conversation.updatedAt,
        ...(page.conversation.repoPath ? { repoPath: page.conversation.repoPath } : {}),
        messages,
        findings: [],
        metadata: { participantSessions: [], warnings: [], running: false, ...page.conversation.metadata } as Conversation["metadata"]
      },
      turns
    };
  }

  /** The feed forgot this device's place: every chat is read again. */
  private async resync(): Promise<number> {
    const client = this.client;
    if (!client) throw new Error("Not linked.");
    const { chats, head } = await client.chats();
    const onServer = new Set(chats.map((chat) => chat.id));
    for (const chat of chats) await this.options.chat.reloadChatFromServer(chat.id);
    // A chat this device holds that the server no longer has (deleted while
    // this device was away), unless this device created or imported it and
    // has not sent it.
    for (const summary of await this.options.storage.listConversations()) {
      if (summary.kind !== "chat" || onServer.has(summary.id)) continue;
      const queued = await this.options.storage.hubClientOps().forConversation(summary.id);
      const unsent = queued.some((row) => (row.kind === "conversation.create" || row.kind === "chat.import") && row.status === "queued");
      if (!unsent) await this.options.chat.reloadChatFromServer(summary.id);
    }
    // Every chat's documents as the server holds them.
    await this.reloadArtifacts(chats.map((chat) => chat.id));
    this.options.log("chat.server.resynced", { chats: chats.length, head });
    // Cards changed while this device's place was forgotten: read them again
    // (once the feed continues from `head`).
    setTimeout(() => {
      void this.options.chat.resumeServerCards().catch(this.failed("chat.server.cards-resume-error"));
    }, 0).unref?.();
    return head;
  }

  /** What the server accepted: documents to their copy, the rest to the chats. */
  private async applyEntries(entries: HubFeedEntry[]): Promise<void> {
    const documents = entries.filter((entry) => entry.effect.kind.startsWith("artifact."));
    const chats = documents.length ? entries.filter((entry) => !entry.effect.kind.startsWith("artifact.")) : entries;
    // Her answers are in the papers here before her message reads as taken: they never look unsent in between.
    // One that cannot be read now never holds the chats back: it is read again with the papers below.
    for (const { conversationId, effect } of chats) {
      for (const artifactId of effect.kind === "message.create" && this.papersMoved(conversationId) ? papersAnsweredIn(effect.message) : []) {
        await this.options.artifacts?.refresh(conversationId, artifactId).catch(this.failed("artifact.server.answered-unread"));
      }
    }
    if (chats.length) await this.options.chat.applyServerEntries(chats);
    if (documents.length) await this.options.artifacts?.applyServerEntries(documents);
  }

  /** Whether the server has this chat's documents: one whose documents this
   *  computer has not moved yet holds the only copy of them. */
  private papersMoved(conversationId: string): boolean {
    return !this.artifactMovesUnknown && !this.pendingArtifactMoves.has(conversationId);
  }

  /** This device's copy of these chats' documents becomes the server's. */
  private async reloadArtifacts(conversationIds: string[]): Promise<void> {
    for (const conversationId of conversationIds) {
      if (this.papersMoved(conversationId)) await this.options.artifacts?.reloadConversation(conversationId);
    }
  }

  /** In the background: a paper held from before statuses gets its own as soon as the server has one for it. */
  private readStatuses(): void {
    void this.options.artifacts?.readStatuses((conversationId) => this.papersMoved(conversationId)).catch(this.failed("artifact.server.statuses-unread"));
  }

  /** Moves (the computer) and reads this device's documents; false while
   *  some chat's documents could not move yet (they are tried again). */
  private async prepareDocuments(client: HubClient): Promise<boolean> {
    if (!this.options.artifacts) return true;
    const moved = this.options.movesChats ? await this.moveDocuments(client, this.options.artifacts) : true;
    await this.syncArtifactsOnce(client);
    return moved;
  }

  private retryDocuments(client: HubClient): void {
    if (this.documentsRetry) return;
    this.documentsRetry = (async () => {
      for (let attempt = 1; this.client === client; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 2_000 * 2 ** Math.min(5, attempt))).unref?.());
        if (!this.linked(client)) return;
        try {
          if (await this.prepareDocuments(client)) {
            this.options.log("artifact.server.prepared", { attempt });
            this.readStatuses();
            return;
          }
        } catch (error) {
          this.options.log("artifact.server.prepare-failed", { attempt, message: error instanceof Error ? error.message : String(error) });
        }
      }
    })().finally(() => { this.documentsRetry = undefined; });
  }

  /** The first time this device links to a server, its copy of every chat's
   *  documents is read from the server (documents are the server's, Д9). */
  private async syncArtifactsOnce(client: HubClient): Promise<void> {
    if (!this.options.artifacts) return;
    const hub = this.options.storage.hub();
    const key = `artifacts-synced:${(await client.health()).hubId}`;
    if (await hub.clientState(key)) return;
    const { chats } = await client.chats();
    await this.reloadArtifacts(chats.map((chat) => chat.id));
    await hub.setClientState(key, new Date().toISOString());
    this.options.log("artifact.server.synced", { chats: chats.length });
  }

  /** The first link to a server that owns the chats: this computer's chats
   *  move there (it held them until now), page by page, each chat once; the
   *  server keeps messages only it had (written on a phone) in their place.
   *  Then every chat is read back as the server holds it. */
  private async moveChats(client: HubClient): Promise<void> {
    const hub = this.options.storage.hub();
    const health = await client.health();
    const doneKey = `ops-moved:${health.hubId}`;
    if (await hub.clientState(doneKey)) return;
    // Moving to another server than before: turns and cards still queued
    // for the old one are not its to take (a claim sent there would leave a
    // turn taken that nothing runs). Turns asked and cards raised are read
    // again from this server once the chats are on it.
    // Once per server: a move tried again keeps what was queued for this one.
    const withdrawnKey = `ops-move-withdrew:${health.hubId}`;
    if (!await hub.clientState(withdrawnKey)) {
      // Only what was queued before this link started: nothing of this
      // process waits for those.
      const ops = this.options.storage.hubClientOps();
      const stale = (await ops.withdrawKinds("turn.", this.startedAt)) + (await ops.withdrawKinds("card.", this.startedAt));
      await hub.setClientState(withdrawnKey, new Date().toISOString());
      if (stale) this.options.log("chat.server.move-withdrew", { ops: stale });
    }
    const started = Date.now();
    const before = await client.chats();
    const local = (await this.options.storage.listConversations()).filter((summary) => summary.kind === "chat");
    let pages = 0;
    for (const summary of local) {
      const chatKey = `ops-moved-chat:${health.hubId}:${summary.id}`;
      if (await hub.clientState(chatKey)) continue;
      await this.options.chat.exportChatForServer(summary.id, async (conversation) => {
        pages += await this.importChat(client, conversation);
      });
      await hub.setClientState(chatKey, new Date().toISOString());
    }
    // Chats deleted here after the server first copied them go there too.
    for (const chat of before.chats) {
      if (await this.options.storage.conversationTombstones().isDeleted(chat.id)) {
        const answer = await client.writeOps([{ opId: newOpId(), kind: "conversation.delete", conversationId: chat.id }]);
        if (answer.results[0]?.status === "rejected") this.options.log("chat.server.move-delete-refused", { conversationId: chat.id, reason: answer.results[0].reason });
      }
    }
    // Read back exactly as the server holds each chat (its places and writers,
    // and the phone's messages this computer never had), from where the feed
    // stands now.
    const { chats, head } = await client.chats();
    await hub.setClientState(HUB_FEED_CURSOR_KEY, String(head));
    for (const chat of chats) await this.options.chat.reloadChatFromServer(chat.id);
    await hub.setClientState(doneKey, new Date().toISOString());
    this.options.log("chat.server.moved", { chats: local.length, pages, serverChats: chats.length, ms: Date.now() - started });
  }

  /**
   * The first link to a server that owns documents: this computer's
   * documents move there, chat by chat, each once, every row as it is (ids,
   * revision ids and hashes, numbering, signatures, drafts, operations);
   * each chat's documents are then read back as the server holds them.
   * Until a chat's documents are on the server, this copy of them is the
   * only one: it is never replaced by the server's (a refused page leaves
   * them here, moved again at the next start).
   */
  private async moveDocuments(client: HubClient, documents: ArtifactClient): Promise<boolean> {
    const hub = this.options.storage.hub();
    const health = await client.health();
    const doneKey = `ops-moved-artifacts:${health.hubId}`;
    if (await hub.clientState(doneKey)) {
      this.pendingArtifactMoves.clear();
      this.artifactMovesUnknown = false;
      return true;
    }
    const chatKey = (conversationId: string) => `ops-moved-artifacts:${health.hubId}:${conversationId}`;
    const local = (await this.options.storage.listConversations()).filter((summary) => summary.kind === "chat");
    for (const summary of local) {
      if (!await hub.clientState(chatKey(summary.id))) this.pendingArtifactMoves.add(summary.id);
    }
    this.artifactMovesUnknown = false;
    const started = Date.now();
    let pages = 0;
    for (const conversationId of [...this.pendingArtifactMoves]) {
      if (await this.options.storage.conversationTombstones().isDeleted(conversationId)) {
        this.pendingArtifactMoves.delete(conversationId);
        continue;
      }
      const moved = await this.importArtifacts(client, documents, conversationId);
      pages += moved.pages;
      if (moved.refusal !== undefined) {
        this.options.log("chat.server.move-artifacts-refused", { conversationId, reason: moved.refusal });
        continue;
      }
      await hub.setClientState(chatKey(conversationId), new Date().toISOString());
      this.pendingArtifactMoves.delete(conversationId);
      await documents.reloadConversation(conversationId);
    }
    if (this.pendingArtifactMoves.size === 0) await hub.setClientState(doneKey, new Date().toISOString());
    this.options.log("artifact.server.moved", { chats: local.length, pages, pending: this.pendingArtifactMoves.size, ms: Date.now() - started });
    return this.pendingArtifactMoves.size === 0;
  }

  /** One chat's documents moved to the server, in pages (every row as it is
   *  here). A page the server refuses stops this chat's move; returns why. */
  private async importArtifacts(client: HubClient, documents: ArtifactClient, conversationId: string): Promise<{ pages: number; refusal?: string }> {
    const rows = await documents.exportConversation(conversationId);
    if (rows.artifacts.length === 0) return { pages: 0 };
    const pages: HubArtifactImportRows[] = [];
    let page: HubArtifactImportRows = {};
    let bytes = 0;
    const add = <K extends keyof HubArtifactImportRows>(key: K, row: NonNullable<HubArtifactImportRows[K]>[number]) => {
      const size = Buffer.byteLength(JSON.stringify(row));
      if (bytes > 0 && bytes + size > IMPORT_PAGE_BYTES) {
        pages.push(page);
        page = {};
        bytes = 0;
      }
      ((page[key] ??= []) as Array<typeof row>).push(row);
      bytes += size;
    };
    // A document before its revisions, revisions before what names them.
    for (const row of rows.artifacts) add("artifacts", row);
    for (const row of rows.revisions) add("revisions", row);
    for (const row of rows.projection) add("projection", row);
    for (const row of rows.signatures) add("signatures", row);
    for (const row of rows.sources) add("sources", row);
    for (const row of rows.drafts) add("drafts", row);
    for (const row of rows.operations) add("operations", row);
    if (bytes > 0) pages.push(page);
    for (let index = 0; index < pages.length; index += 1) {
      const op: HubOp = { opId: newOpId(), kind: "artifact.import", conversationId, rows: pages[index]! };
      await this.putPictures([op], client);
      const answer = await client.writeOps([op]);
      const result = answer.results[0];
      if (!result) throw new Error(`The server did not answer for the papers of chat ${conversationId}.`);
      if (result.status === "rejected") return { pages: index, refusal: result.reason };
      const kept = result.artifact?.result;
      const refused = kept?.ok ? (kept.value as { refused?: string[] }).refused ?? [] : [];
      if (refused.length) this.options.log("chat.server.move-artifact-rows-refused", { conversationId, refused: refused.slice(0, 20) });
    }
    return { pages: pages.length };
  }

  /** One chat moved to the server, in pages; returns the writes sent. */
  private async importChat(client: HubClient, conversation: Conversation): Promise<number> {
    // A closed Accord's line the old server refused draws nothing: moved, it
    // would fold that Accord on every device. An urgent alert's card this
    // computer put up itself stays here: moved, it would stand on the server
    // as the member's plain message under the id the server's own card
    // takes once the alert is raised there.
    const ops = chatImportOps(conversation, conversation.messages
      .filter((message) => !(accordClosedLaunchId(message) && message.metadata?.serverRejected))
      .filter((message) => !(message.metadata?.serverPlaceholder && message.metadata.urgentAlert)));
    for (const op of ops) {
      // Its pictures go first, as with every message written to a server:
      // made while this computer had only the server inside the app, or
      // before the User set up this one, they are not there yet.
      await this.putPictures([op], client);
      await this.writeOne(client, op);
    }
    return ops.length;
  }

  private async writeOne(client: HubClient, op: HubOp): Promise<void> {
    const answer = await client.writeOps([op]);
    const result = answer.results[0];
    if (!result || result.status === "rejected") {
      throw new Error(`The server did not take chat ${op.conversationId}: ${result && result.status === "rejected" ? result.reason : "no answer"}`);
    }
  }
}

/** The operation's answer, or undefined when none came within `ms`. */
async function answerWithin(ops: HubOpsClient, opId: string, ms: number): Promise<HubOpOutcome | undefined> {
  const cancel = new AbortController();
  const timer = setTimeout(() => cancel.abort(), ms);
  try {
    return await ops.waitFor(opId, cancel.signal);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
