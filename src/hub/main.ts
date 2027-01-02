import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ChatSearchService } from "../main/services/chatSearch";
import { APP_CHAT_SEND_MESSAGE_TOOL } from "../shared/appMcpToolContracts";
import { deviceIdForPublicKey } from "../main/services/hubAuth";
import { ArtifactStore } from "../main/services/artifactStore";
import { StorageService } from "../main/services/storage";
import { createHeadlessPlatform, setHostPlatform, userDataPath } from "../main/platform";
import { HubOps } from "./hubOps";
import { PaperNotices } from "./paperNotices";
import { PAPER_VIEW_LASTS_MS } from "../shared/paperView";
import { HubMemory } from "./hubMemory";
import { HubCrossChat } from "./hubCrossChat";
import { HubTasks } from "./hubTasks";
import { HubSemantic } from "./semantic/hubSemantic";
import { HubAlerts, type HubAlertsOptions } from "./hubAlerts";
import { HubPush, loadOrCreateVapidKeys } from "./hubPush";
import { HubRetention, hubRetentionConfig } from "./hubRetention";
import { HubChangeFeed, HubPhoneApi } from "./hubPhone";
import { HubProgress, HubWaker, cardNotice, phoneMessageHomes, replyNotice, signNotice, turnHomes } from "./hubPhoneState";
import { isDeviceEventBlobReference } from "../shared/deviceEventBlobs";
import { isMainSessionChat } from "../shared/mainSession";
import { isReplyNews } from "../shared/nothingNew";
import { HubServer } from "./hubServer";
import type { MachineKeyNotice } from "./hubServer/machineDiskKeys";
import type { ChatAppToolApproval } from "../shared/types";
import { machineStartNotice } from "../shared/machineStartTexts";
import { taskBlockOf } from "../shared/taskCards";
import { readCloudInstanceId } from "./hubInstance";
import { MACHINE_SETTINGS_PIN_REASON } from "./hubServer/requestChecks";
import { loadOrCreateHubKey, type HubKey } from "./hubKey";
import { readAllowedAddresses } from "./hubServer/allowedAddresses";

declare const __HUB_VERSION__: string | undefined;
const HUB_VERSION = typeof __HUB_VERSION__ === "string" ? __HUB_VERSION__ : "dev";

interface HubArgs {
  userDataDir?: string;
  /** Setup only: the owner desktop's identity on stdin, then exit. */
  setOwner?: boolean;
  httpPort: number;
  httpsPort: number;
  host?: string;
  cert?: string;
  key?: string;
  acmeWebroot?: string;
  /** The file with the only addresses the server answers (setup writes it). */
  allowedAddresses?: string;
  /** Local runs only: serve the whole API over plain HTTP. */
  insecureHttp?: boolean;
}

function parseArgs(argv: string[]): HubArgs {
  const args: HubArgs = { httpPort: 80, httpsPort: 443 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = (): string => {
      const value = argv[++index];
      if (!value) throw new Error(`${arg} needs a value.`);
      return value;
    };
    if (arg === "--user-data") args.userDataDir = next();
    else if (arg === "--set-owner") args.setOwner = true;
    else if (arg === "--http-port") args.httpPort = Number(next());
    else if (arg === "--https-port") args.httpsPort = Number(next());
    else if (arg === "--host") args.host = next();
    else if (arg === "--cert") args.cert = next();
    else if (arg === "--key") args.key = next();
    else if (arg === "--acme-webroot") args.acmeWebroot = next();
    else if (arg === "--allowed-addresses") args.allowedAddresses = next();
    else if (arg === "--insecure-http") args.insecureHttp = true;
    else throw new Error(`Unknown argument ${arg}.`);
  }
  return args;
}

async function readStdin(limit = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new Error("The setup input is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The storage keeps a sqlite3 child open; a setup command prints one line and exits. */
function finish(result: unknown): Promise<never> {
  return new Promise(() => {
    process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
  });
}

/** Who the hub's pushes say they come from. */
const PUSH_SUBJECT = "mailto:push@accordagents.com";

export function hubId(dir = userDataPath()): string {
  const file = path.join(dir, "hub-id.json");
  if (existsSync(file)) {
    const stored = JSON.parse(readFileSync(file, "utf8")) as { hubId?: string };
    if (stored.hubId) return stored.hubId;
  }
  const id = `hub-${randomUUID()}`;
  writeFileSync(file, JSON.stringify({ hubId: id }), { mode: 0o600 });
  return id;
}

/** What a phone's notification says about a machine's disk key (agreement on
 *  disk encryption, 12; the words are settled with the mockups v16). */
function machineKeyNotice(notice: MachineKeyNotice): Parameters<ReturnType<StorageService["hub"]>["addNotice"]>[0] {
  const words = machineStartNotice(notice.machineName, notice.addressChanged === true, "phone");
  return { conversationId: "", kind: "machine", title: words.title, body: words.body, createdAt: new Date().toISOString() };
}

/**
 * The hub's parts and how they hear of each other: the chats as the server
 * owns them (operations, the feed, turns, cards), and what the phone is shown
 * and rung for. Shared by the program, the server inside the app and their
 * tests, so a test runs the hub as it is put together.
 */
export function composeHub(options: {
  storage: StorageService;
  hubId: string;
  version: string;
  keys: { publicKey: string; privateJwk: import("node:crypto").JsonWebKey };
  /** The server's own key, which proves it to its devices. */
  hubKey?: HubKey;
  log: (event: string, payload: Record<string, unknown>) => void;
  acmeWebroot?: string;
  /** The only addresses answered; none given: any address. */
  allowedAddresses?: readonly string[];
  /** Local QA and tests: where the EC2 API is reached instead of AWS. */
  ec2Endpoint?: string;
  /** Tests: the push service and AWS are stand-ins. */
  fetchImpl?: typeof fetch;
  pushDebounceMs?: number;
  /** The server inside the app: alerts go out only while it runs. */
  embedded?: boolean;
  /** Tests: Telegram and Twilio stand-ins, and quicker alert timing. */
  alerts?: Partial<Pick<HubAlertsOptions, "telegramBaseUrl" | "twilioBaseUrl" | "callPollMs" | "callRetryMs" | "callLostMs" | "minuteMs" | "telegramRetryMs" | "telegramWaitSeconds" | "now">>;
}) {
  const { storage, log } = options;
  // Which chats' copies changed, for the phones reading them here.
  const feed = new HubChangeFeed();
  const progress = new HubProgress();
  const waker = new HubWaker({ storage, endpointOverride: options.ec2Endpoint, log, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
  // Set below: the push asks the phone views whether a phone is looking.
  let phone: HubPhoneApi | undefined;
  const push = new HubPush({
    storage, keys: options.keys, subject: PUSH_SUBJECT, isActive: (deviceId) => phone?.isActive(deviceId) ?? false, log,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.pushDebounceMs !== undefined ? { debounceMs: options.pushDebounceMs, minIntervalMs: options.pushDebounceMs } : {})
  });
  const notify = async (notice: Parameters<ReturnType<StorageService["hub"]>["addNotice"]>[0]): Promise<void> => {
    const seq = await storage.hub().addNotice(notice);
    await push.noteNotice({ seq, conversationId: notice.conversationId });
  };
  // The chats as the server owns them (agreements Д1–Д5): devices' writes,
  // the feed they read, and turns.
  const ops = new HubOps(storage, log);
  // Search by meaning, once the User gives her OpenAI key (Settings → General).
  const qaOpenAi = process.env.ACCORDAGENTS_HUB_OPENAI_URL?.trim();
  const semantic = new HubSemantic({
    storage, log,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    // Local QA only: an OpenAI stand-in on this computer.
    ...(qaOpenAi && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(qaOpenAi) ? { openAiBaseUrl: qaOpenAi } : {})
  });
  /** The machine a member of a chat runs on, if it runs on one. Read
   *  without the chat's messages: a chat can be thousands of them. */
  const turnHome = async (conversationId: string, participantId: string): Promise<string | undefined> => {
    const opened = await storage.openConversation(conversationId, 1);
    const participants = Array.isArray(opened?.conversation.metadata?.participants)
      ? opened!.conversation.metadata.participants as Array<{ id?: unknown; homeMachineId?: unknown }> : [];
    const home = participants.find((participant) => participant?.id === participantId)?.homeMachineId;
    return typeof home === "string" && home ? home : undefined;
  };
  /** The app_tasks_block call whose cards rang the phone last. */
  let rungBatch: string | undefined;
  ops.onApplied(({ entry, conversation, previous }) => {
    const effect = entry.effect;
    // A document changed: no chat did (its note is a message of its own). What
    // has no note a phone showing the document, or its card in the chat, learns of here.
    if (effect.kind.startsWith("artifact.") && "note" in effect && effect.note) return;
    feed.note(entry.conversationId);
    // A card raised for the User rings the phone once: raised again while
    // it waits (what it shows changed), it keeps the moment it was raised.
    // One its member's device decided itself (an addition its policy
    // allowed, shown waiting to be made) asks nothing and rings nobody; nor
    // does one the phone does not show (mentions of an older message). Cards
    // that block a task and were raised together ring once, and the app's own
    // after a failure not at all: the failed reply said it.
    const asked = (effect.kind === "card.raise" ? (effect.card.card as { approval?: { status?: unknown } }).approval?.status : undefined) ?? "pending";
    if (effect.kind === "card.raise" && conversation && effect.card.state === "pending" && effect.card.raisedAt === entry.acceptedAt && asked === "pending" &&
        effect.card.cardKind !== "mention") {
      const block = taskBlockOf((effect.card.card as { approval?: ChatAppToolApproval }).approval);
      if (block?.failure || (block && block.batchId === rungBatch)) return;
      if (block) rungBatch = block.batchId;
      void notify(cardNotice(conversation, effect.card)).catch((error) => log("hub.notice.error", { message: error instanceof Error ? error.message : String(error) }));
      return;
    }
    // The User's answer to a card of a member on a machine is work for that
    // machine: it applies the answer, as the computer applies one for its
    // own members (a stopped machine is woken for it).
    if (effect.kind === "card.answer" && effect.card.state === "answered" && effect.card.participantId) {
      void turnHome(effect.card.conversationId, effect.card.participantId).then((machineId) => {
        if (machineId) waker.noteWork(machineId, entry.seq);
      }).catch(() => undefined);
      return;
    }
    // A turn asked of a member on a machine (a continuation, another
    // member's request, a compaction) is work for that machine too.
    if (effect.kind === "turn.request" && effect.turn.state === "requested") {
      void turnHome(effect.turn.conversationId, effect.turn.participantId).then((machineId) => {
        if (machineId) waker.noteWork(machineId, entry.seq);
      }).catch(() => undefined);
      return;
    }
    // Search by meaning forgets what is gone, and takes in a chat moved here.
    if (effect.kind === "conversation.delete") semantic.chatRemoved(entry.conversationId);
    if (effect.kind === "message.remove") semantic.messageRemoved(entry.conversationId, effect.messageId);
    if (effect.kind === "chat.import" && effect.last && conversation?.kind === "chat") semantic.chatImported(conversation.id);
    if (!conversation || (effect.kind !== "message.create" && effect.kind !== "message.update")) return;
    const message = effect.message;
    // Printed for search by meaning once it is a finished, shown message.
    if (conversation.kind === "chat") semantic.messageChanged(conversation.id, message);
    // A member's reply that is done now and was running (or new and done).
    const settled = message.role === "participant" && (message.status === "done" || message.status === "error") &&
      (effect.kind === "message.create" || previous?.status === "pending");
    if (settled) {
      const runId = typeof message.metadata?.runId === "string" ? message.metadata.runId : undefined;
      // A member's post during its turn (its reply tool) carries the turn's
      // run id but ends nothing: the turn's progress goes on arriving, as
      // changes to what the server already holds, so it must not be dropped.
      const midTurnPost = message.metadata?.appMessageSource === APP_CHAT_SEND_MESSAGE_TOOL;
      if (runId && !midTurnPost) progress.settle(runId);
      // A member's line that is not the User's to see, or no news to her, rings nobody.
      if (message.metadata?.hiddenFromTimeline !== true && isReplyNews(message, isMainSessionChat(conversation.metadata))) {
        void notify(replyNotice(conversation, message)).catch((error) => log("hub.notice.error", { message: error instanceof Error ? error.message : String(error) }));
      }
    }
    // Work for a member on a machine that is not reading: woken soon.
    if (effect.kind === "message.create" && message.role === "user") {
      for (const machineId of phoneMessageHomes(conversation, message)) waker.noteWork(machineId, entry.seq);
    }
    // A task's notice the server wrote (a comment under the task, its move)
    // carries the turn that wakes its member: work for that member's
    // machine as the User's message is, so a stopped machine is woken for it.
    if (effect.kind === "message.create" && message.role === "system" && effect.turns?.length) {
      for (const machineId of turnHomes(conversation, effect.turns)) waker.noteWork(machineId, entry.seq);
    }
  });
  const search = new ChatSearchService(storage);
  phone = new HubPhoneApi({
    store: storage,
    feed,
    progress,
    waker,
    machineNames: async () => new Map((await storage.hub().devices())
      .filter((device) => device.role === "machine" && device.machineId)
      .map((device) => [device.machineId as string, device.name])),
    openDecisions: (conversationId) => ops.artifacts.store.openDecisions(conversationId),
    signRequests: (conversationId) => ops.artifacts.store.signRequests(conversationId),
    papers: (conversationId) => ops.artifacts.onPage(conversationId),
    accords: (conversationId) => ops.artifacts.store.accordRecords(conversationId),
    paperFiles: (conversationId) => ops.artifacts.store.files(conversationId),
    log
  });
  const phoneApi = phone;
  // Members' long-term memory, beside the chats (shared/memory.ts).
  const memory = new HubMemory(storage, log, undefined, { semantic, chatSearch: search });
  // Tasks and their boards, beside memory (shared/tasks.ts).
  const tasks = new HubTasks(storage, log);
  // A chat's members or archive changed: its tasks nobody can work on any
  // more leave the work column (HubTasks.chatChanged).
  tasks.followChats(ops);
  // A comment under a task, or its move to a blocked or done column, is
  // written into the chat of each member it concerns, with the turn that
  // wakes it there (HubOps.writeServerNotice).
  tasks.useNotices(ops);
  // The cards that block tasks are the server's own (shared/taskCards.ts).
  tasks.useCards(ops);
  const paperNotices = new PaperNotices(ops, storage.hubOps(), log);
  ops.onApplied(({ entry }) => {
    void paperNotices.applied(entry);
    if ("did" in entry.effect && entry.effect.did === "artifact.askSign") void ringForSignature(entry.conversationId, entry.effect.artifactId);
  });
  // On a task, that task's card rings.
  const ringForSignature = async (conversationId: string, artifactId: string): Promise<void> => {
    try {
      const by = (await ops.artifacts.store.getById(artifactId))?.paper?.signRequest?.by;
      const chat = by && !await tasks.hasPaper(artifactId) ? await ops.chat(conversationId) : undefined;
      if (by && chat) await notify(signNotice(chat, by));
    } catch (error) {
      log("hub.notice.error", { message: error instanceof Error ? error.message : String(error) });
    }
  };
  ops.onPaperEdited((artifactId) => void paperNotices.edited(artifactId));
  void paperNotices.reconcile();
  setTimeout(() => void paperNotices.editedBefore(), PAPER_VIEW_LASTS_MS).unref?.();
  // Messages between chats, and chats a main session starts (shared/crossChat.ts).
  const crossChat = new HubCrossChat(storage, ops, log);
  // Urgent alerts: Telegram, then calls (shared/urgentAlerts.ts).
  // Local QA only: Telegram and Twilio stand-ins on this computer.
  const qaTelegram = process.env.ACCORDAGENTS_ALERTS_TELEGRAM_URL?.trim();
  const qaTwilio = process.env.ACCORDAGENTS_ALERTS_TWILIO_URL?.trim();
  const alerts = new HubAlerts({
    storage, ops, log,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(qaTelegram && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(qaTelegram) ? { telegramBaseUrl: qaTelegram } : {}),
    ...(qaTwilio && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(qaTwilio) ? { twilioBaseUrl: qaTwilio } : {}),
    ...(options.embedded ? { embedded: true } : {}),
    ...options.alerts
  });
  const server = new HubServer({
    hubId: options.hubId, version: options.version, storage, search, vapidPublicKey: options.keys.publicKey,
    ...(options.hubKey ? { hubKey: options.hubKey } : {}),
    ...(options.acmeWebroot ? { acmeWebroot: options.acmeWebroot } : {}), debugLog: log,
    ...(options.allowedAddresses ? { allowedAddresses: options.allowedAddresses } : {}),
    phone: phoneApi,
    onCatalogChanged: () => phoneApi.catalogChanged(),
    onProgress: (frames) => { for (const frame of frames) progress.noteFrame(frame); },
    ops,
    memory,
    tasks,
    crossChat,
    alerts,
    // A machine's start waits for the owner: her phones that see the whole
    // account are rung (none of one chat).
    onMachineKeyNotice: (notice) => {
      void notify(machineKeyNotice(notice)).catch((error) => log("hub.notice.error", { message: error instanceof Error ? error.message : String(error) }));
    }
  });
  crossChat.useConnected(() => server.connectedDevices());
  waker.start();
  void semantic.start().catch((error: unknown) => log("hub.semantic.start-error", { message: error instanceof Error ? error.message : String(error) }));
  void alerts.start().catch((error: unknown) => log("hub.alerts.start-error", { message: error instanceof Error ? error.message : String(error) }));
  // What the server kept for the order of signed events it had before it
  // owned the chats (Д7): nothing reads it any more, and it goes once, in the
  // background. The bodies (pictures, avatars) are the server's and stay.
  const dropping = new AbortController();
  const dropped = storage.dropLegacyEventTables({ keepBodies: true, signal: dropping.signal, log })
    .catch((error: unknown) => log("hub.legacy-tables.error", { message: error instanceof Error ? error.message : String(error) }));
  return {
    server, push, waker, feed, progress, phone: phoneApi, ops, memory, tasks, alerts, semantic,
    close: async () => {
      push.close();
      waker.close();
      await alerts.close();
      await semantic.close();
      dropping.abort();
      await server.close();
      await dropped;
    }
  };
}

export async function startHub(args: HubArgs): Promise<() => Promise<void>> {
  setHostPlatform(createHeadlessPlatform({ userDataDir: args.userDataDir, appVersion: HUB_VERSION }));
  const storage = new StorageService({ sqliteExecutable: "sqlite3" });
  await storage.init();
  const log = (event: string, payload: Record<string, unknown>): void => {
    process.stdout.write(`${JSON.stringify({ event, at: new Date().toISOString(), ...payload })}\n`);
  };

  if (args.setOwner) {
    const owner = JSON.parse(await readStdin()) as { deviceId?: string; publicKeyDerBase64?: string; name?: string };
    if (typeof owner.publicKeyDerBase64 !== "string" || deviceIdForPublicKey(owner.publicKeyDerBase64) !== owner.deviceId) {
      throw new Error("The owner identity is invalid.");
    }
    const before = (await storage.hub().devices()).find((device) => device.role === "owner");
    if (before && before.deviceId !== owner.deviceId) {
      // Said in a line the setup reads, so it can offer to start over.
      return finish({ ok: false, reason: "another-owner", hubId: hubId() });
    }
    await storage.hub().setOwner({ deviceId: owner.deviceId, publicKeyDerBase64: owner.publicKeyDerBase64, name: owner.name || "Desktop", addedAt: new Date().toISOString() });
    // With the server's own key: the owner learns it here, over the SSH
    // channel it set the server up through, and from then on accepts only a
    // server that proves it holds it.
    return finish({ ok: true, hubId: hubId(), hubKey: loadOrCreateHubKey(userDataPath(), { replaceUnreadable: true }).publicKeyDerBase64, alreadyOwner: Boolean(before) });
  }

  // The service, not a one-off setup command, compacts its database.
  await storage.keepFileCompact();
  const keys = loadOrCreateVapidKeys(path.join(userDataPath(), "vapid.json"));
  const allowedAddresses = readAllowedAddresses(args.allowedAddresses, log);
  if (allowedAddresses) log("hub.allowed-addresses", { count: allowedAddresses.length });
  const hub = composeHub({
    storage, hubId: hubId(), version: HUB_VERSION, keys, hubKey: startupHubKey(log), log, acmeWebroot: args.acmeWebroot,
    ...(allowedAddresses ? { allowedAddresses } : {}),
    // QA only: a stand-in for AWS on this computer. A signed start request
    // never goes to any other address than AWS's own.
    ec2Endpoint: loopbackEndpoint(process.env.ACCORDAGENTS_HUB_EC2_ENDPOINT)
  });
  const { server } = hub;
  // Before it answers anyone: a server on another instance than last time
  // was restored from a snapshot, and releases no disk key until its owner's
  // computer checks the roster with it.
  // A slow metadata service is asked again: a server that cannot tell its
  // instance waits for the roster as a restored one does.
  await server.noteInstance(await readCloudInstanceId(fetch, 3));
  const https = Boolean(args.cert && args.key && existsSync(args.cert) && existsSync(args.key));
  if (https) {
    await server.listenHttps(args.httpsPort, { cert: args.cert!, key: args.key! }, args.host);
  } else if (args.cert) {
    log("hub.tls.missing", { cert: args.cert });
  }
  // Plain HTTP serves the certificate challenge and, before there is a
  // certificate, the health check the setup reads.
  await server.listenHttp(args.httpPort, args.host, { openOnly: !args.insecureHttp });
  // Bodies the chats and the catalog name, pinned once on a server updated
  // from a program that did not pin them (the sweep would take them).
  await pinNamedBodies(storage, hub.tasks).catch((error: unknown) => log("hub.blob-pins.error", { message: error instanceof Error ? error.message : String(error) }));
  // Rings the stopped program had scheduled and did not ring.
  await hub.push.rearm().catch((error: unknown) => log("hub.push.rearm-error", { message: error instanceof Error ? error.message : String(error) }));
  // The feed stays bounded: what every reader read, past its grace period;
  // and so do the bodies (what nothing names any more).
  const retention = new HubRetention({
    storage, config: hubRetentionConfig(), log,
    bodiesReady: async () => Boolean(await storage.hub().document(BLOB_PINS_DONE_KEY)),
    renewPins: async () => {
      // Each on its own: a failure of one never skips the other's pins.
      await renewSessionPins(storage).catch((error: unknown) => log("hub.session-pins.error", { message: error instanceof Error ? error.message : String(error) }));
      await renewMachineSettingsPins(storage).catch((error: unknown) => log("hub.machine-settings-pins.error", { message: error instanceof Error ? error.message : String(error) }));
      await renewPicturePins(storage, hub.tasks);
    }
  });
  retention.start();
  log("hub.started", { version: HUB_VERSION, https, httpPort: args.httpPort });
  return async () => {
    const closing = hub.close();
    await retention.close();
    await closing;
  };
}

/** A stop that has not finished by then exits anyway: everything the hub
 *  keeps is written in transactions, and a stop that hangs only makes the
 *  service manager wait for its kill timeout. */
const SHUTDOWN_DEADLINE_MS = 5_000;

if (require.main === module) {
  let stop: (() => Promise<void>) | undefined;
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    const started = Date.now();
    setTimeout(() => {
      process.stdout.write(`${JSON.stringify({ event: "hub.stop.deadline", at: new Date().toISOString(), ms: Date.now() - started })}\n`);
      process.exit(0);
    }, SHUTDOWN_DEADLINE_MS).unref();
    void (stop ? stop() : Promise.resolve()).finally(() => {
      process.stdout.write(`${JSON.stringify({ event: "hub.stopped", at: new Date().toISOString(), ms: Date.now() - started })}\n`, () => process.exit(0));
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  startHub(parseArgs(process.argv.slice(2))).then((close) => { stop = close; }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}

async function pinNamedBodies(storage: StorageService, tasks: HubTasks): Promise<void> {
  const hub = storage.hub();
  if (await hub.document(BLOB_PINS_DONE_KEY)) return;
  const blobs = storage.deviceEventBlobs();
  await blobs.pin(await namedAttachmentHashes(storage, tasks), "attachment");
  const catalog = (await hub.document("composer-catalog"))?.value as { avatars?: Record<string, { blob?: unknown }> } | undefined;
  const avatars = Object.values(catalog?.avatars ?? {}).map((entry) => entry?.blob).filter(isDeviceEventBlobReference).map((blob) => blob.blobHash);
  if (avatars.length > 0) await blobs.pin(avatars, "catalog");
  await hub.setDocument(BLOB_PINS_DONE_KEY, { at: new Date().toISOString() }, new Date().toISOString());
}

/** The bodies the chats' messages, cards, papers and tasks name. */
async function namedAttachmentHashes(storage: StorageService, tasks: HubTasks): Promise<string[]> {
  const database = storage.sqlExecutor();
  const files = await new ArtifactStore(database.path, "sqlite3", database).files();
  return [...await storage.hub().namedPictureHashes(), ...await storage.hubOps().cardPictureHashes(), ...await tasks.fileHashes(), ...files.flatMap(({ hubBlob }) => (hubBlob ? [hubBlob.blobHash] : []))];
}

const BLOB_PINS_DONE_KEY = "blob-pins-v1";
const PICTURE_PINS_RENEWED_KEY = "picture-pins-renewed";
/** How often the pictures the chats name are looked up again (a picture
 *  whose message or chat went is let go then). */
const PICTURE_PINS_RENEW_MS = 24 * 60 * 60_000;

async function renewPicturePins(storage: StorageService, tasks: HubTasks): Promise<void> {
  const hub = storage.hub();
  const last = Date.parse(((await hub.document(PICTURE_PINS_RENEWED_KEY))?.value as { at?: string } | undefined)?.at ?? "");
  if (Number.isFinite(last) && Date.now() - last < PICTURE_PINS_RENEW_MS) return;
  await storage.deviceEventBlobs().pinOnly(await namedAttachmentHashes(storage, tasks), "attachment");
  await hub.setDocument(PICTURE_PINS_RENEWED_KEY, { at: new Date().toISOString() }, new Date().toISOString());
}

/** A member's session handed over for its move is kept while the member
 *  names it (until its new device took it), looked up before every sweep:
 *  it was put up with a day's pin only. */
async function renewSessionPins(storage: StorageService): Promise<void> {
  await storage.deviceEventBlobs().pinOnly(await storage.hub().namedSessionHandoffHashes(), "session");
}

/** The parts of the User's agent setup a machine's settings name are kept
 *  while that machine is in the roster, looked up before every sweep. */
async function renewMachineSettingsPins(storage: StorageService): Promise<void> {
  await storage.deviceEventBlobs().pinOnly(await storage.hub().namedMachineSettingsHashes(), MACHINE_SETTINGS_PIN_REASON);
}

function loopbackEndpoint(value: string | undefined): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The server's key at start. An unreadable one keeps the server up without
 *  proving itself (its devices say so, and setting it up again replaces it),
 *  rather than failing every start. */
function startupHubKey(log: (event: string, payload: Record<string, unknown>) => void): HubKey | undefined {
  try {
    return loadOrCreateHubKey(userDataPath());
  } catch (error) {
    log("hub.key.unreadable", { message: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}
