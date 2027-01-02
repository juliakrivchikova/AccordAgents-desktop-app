import { createHubDeviceClient, type HubDeviceIdentity } from "../../shared/hubDeviceClient";
import { HUB_ARTIFACT_PATH, type HubOp } from "../../shared/hubOps";
import { HUB_PAPER_VIEW_PATH, saidAt } from "../../shared/paperView";
import { MACHINE_STARTS_CONFIRM_PATH, MACHINE_STARTS_PATH, MACHINE_STARTS_REMOVE_PATH } from "../../shared/machineDiskKey";
import type { PaperViewRequest } from "../../shared/types";
import { HUB_ALERTS_PATH, type HubAlertRequest } from "../../shared/urgentAlerts";
import {
  NOTICES_PATH, readAlert, readArtifact, readCallFrom, readChanges, readChatList, readComposer, readDone, readMachines, readMachineStarts, readMedia, readMessage,
  readNewChat, readNotices, readOpResults, readPage, readProgress, readRevision, readWake, SEEN_PATH, type ChangesAnswer
} from "./answers";
import { AnswerError, failureOf, needsPairing, type Failure } from "./failures";
import type { Reader } from "./read";
import { readUrgentAlert } from "./timeline";

/** How long the server holds a request for changes open when it has none. */
const CHANGES_WAIT_MS = 25_000;
/** The server reads the draft only to know whom it is for; the address must not outgrow what a proxy takes. */
const COMPOSER_DRAFT_MAX_CHARS = 2_000;

/**
 * Everything the phone asks of her server, answered in the phone's own types.
 * Every call either resolves with a checked answer or rejects: `failureOf`
 * says why, in words for her.
 */
export const createServer = (options: {
  hubUrl: string;
  identity: () => Promise<HubDeviceIdentity>;
  fetch?: typeof fetch;
  /** Told at the first request that shows it, whoever asked: only a new pairing helps this phone. */
  onLost?: (failure: Failure) => void;
  /** The phone was closed: what is answered from then on reaches nothing, or it would land among what the next pairing keeps. */
  isOver?: () => boolean;
}) => {
  const client = createHubDeviceClient({ hubUrl: options.hubUrl, identity: options.identity, fetchImpl: options.fetch });

  const heard = <T>(answer: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    const unlessOver = <A>(tell: (said: A) => void) => (said: A): void => {
      if (!options.isOver?.()) tell(said);
    };
    answer.then(unlessOver(resolve), unlessOver((error: unknown) => {
      const failure = failureOf(error);
      if (needsPairing(failure)) options.onLost?.(failure);
      reject(error);
    }));
  });

  const checked = <T>(read: Reader<T>, answer: unknown): T => {
    const found = read(answer);
    if (found === undefined) throw new AnswerError("Your server answered something this app cannot read.");
    return found;
  };
  const get = async <T>(read: Reader<T>, path: string, query: Record<string, string | number | undefined> = {}, init?: { timeoutMs?: number; stop?: AbortSignal }): Promise<T> =>
    checked(read, await heard(client.getJson(path, query, init)));
  const post = async <T>(read: Reader<T>, path: string, body: unknown): Promise<T> => checked(read, await heard(client.postJson<unknown>(path, body)));
  const alert = async (request: HubAlertRequest): Promise<unknown> => {
    const answer = await post(readAlert, HUB_ALERTS_PATH, request);
    if ("refused" in answer) throw new AnswerError(answer.refused, answer.code);
    return answer.value;
  };

  return {
    chats: () => get(readChatList, "/v1/phone/chats"),
    newestPage: (conversationId: string) => get(readPage, "/v1/phone/timeline", { conversationId }),
    pageBefore: (conversationId: string, beforeMessageId: string) => get(readPage, "/v1/phone/timeline", { conversationId, beforeMessageId }),
    message: (conversationId: string, messageId: string) => get(readMessage, "/v1/phone/timeline", { conversationId, messageId }),
    /** The answers being written in a chat right now. */
    progress: (conversationId: string) => get(readProgress, "/v1/phone/progress", { conversationId }),
    /** What changed since a place in the server's order, or since nothing. `hold`: when nothing did, the server answers later, unless `stop` ends the wait. */
    changes: (stop: AbortSignal, after: Pick<ChangesAnswer, "instance" | "seq"> = { instance: "none", seq: 0 }, hold = false) =>
      get(readChanges, "/v1/phone/changes", { instance: after.instance, after: after.seq, waitMs: hold ? CHANGES_WAIT_MS : 0 }, { stop, ...(hold ? { timeoutMs: CHANGES_WAIT_MS + 15_000 } : {}) }),
    /** What `/` offers in a chat for the draft as it stands. */
    composer: (conversationId: string, query: string, draft: string) =>
      get(readComposer, "/v1/phone/composer", { conversationId, query, content: draft.slice(0, COMPOSER_DRAFT_MAX_CHARS) }),
    newChat: (fork?: { conversationId: string; participantId: string }, timeoutMs?: number) =>
      get(readNewChat, "/v1/phone/new-chat", fork ? { forkOf: fork.conversationId, participantId: fork.participantId } : {}, { timeoutMs }),
    /** A file of a message; without one, of a document in the chat. */
    attachment: (conversationId: string, messageId: string | undefined, attachmentId: string) =>
      get(readMedia, "/v1/phone/attachment", { conversationId, messageId, attachmentId }),
    avatar: (conversationId: string, avatarId: string) => get(readMedia, "/v1/phone/avatar", { conversationId, avatarId }),
    notices: () => get(readNotices, NOTICES_PATH),
    markSeen: (through: number) => post(readDone, SEEN_PATH, { through }),
    machines: () => get(readMachines, "/v1/phone/machines"),
    /** Starts a stopped machine; resolves with what the server says of it. */
    wakeMachine: async (machineId: string): Promise<string> => {
      const { started, message } = await post(readWake, "/v1/phone/wake", { machineId });
      if (!started) throw new AnswerError(message);
      return message;
    },
    machineStarts: () => get(readMachineStarts, MACHINE_STARTS_PATH, {}, { timeoutMs: 10_000 }),
    confirmMachineStart: (requestId: string, startHash: string) => post(readDone, MACHINE_STARTS_CONFIRM_PATH, { requestId, startHash }),
    removeMachine: (deviceId: string) => post(readDone, MACHINE_STARTS_REMOVE_PATH, { deviceId }),
    artifact: (artifactId: string) => get(readArtifact, HUB_ARTIFACT_PATH, { artifactId }),
    artifactRevision: (artifactId: string, revision: string) => get(readRevision, HUB_ARTIFACT_PATH, { artifactId, revision }),
    /** What she has of a paper on this screen. */
    paperView: (request: PaperViewRequest) => post(readDone, HUB_PAPER_VIEW_PATH, { ...request, at: saidAt() }),
    /** Got it, or the cross of one that waits for none. Resolves with the alert as it is then. */
    closeAlert: async (alertId: string) => checked(readUrgentAlert, await alert({ action: "close", alertId })),
    /** The number her alert calls come from. A server before 1.11.12 refuses with the code `access_denied`. */
    alertCallFrom: async () => checked(readCallFrom, await alert({ action: "phone.call-from" })),
    health: () => client.health(),
    pushKey: () => heard(client.vapidKey()),
    subscribeToPush: (subscription: PushSubscriptionJSON) => heard(client.registerPushSubscription(subscription)),
    /** Only the queue sends operations and bytes: everything she does goes through it. */
    sendOps: async (ops: HubOp[]) => checked(readOpResults, await heard(client.postOps(ops))),
    upload: (bytes: Uint8Array) => heard(client.uploadBlob(bytes))
  };
};

export type Server = ReturnType<typeof createServer>;
