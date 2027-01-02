import type { HubNotice } from "../../main/services/hubStorage";
import type { HubArtifactResponse, HubArtifactRevisionResponse } from "../../shared/hubArtifactAnswers";
import type { HubArtifactState, HubOpResult } from "../../shared/hubOps";
import { isHubPhoneScope, type HubMachineStatus, type HubNewChatOptions, type HubPhoneCertificate, type HubPhoneEnrollResponse, type HubPhoneForkSource } from "../../shared/hubProtocol";
import type { MachineStartRequestView } from "../../shared/machineDiskKey";
import type { AccordRecord, ChatSkillMention, OpenDecisions, OpenSignRequest, PaperOnPage } from "../../shared/types";
import type { UrgentAlertCallFrom } from "../../shared/urgentAlerts";
import { readCard, type Card } from "./cards";
import { readChat, type Chat } from "./chats";
import { readPapersOnPage, readSignRequests } from "./papers";
import { asSent, count, isRecord, list, moment, name, oneOf, or, shape, words, yes, yesOrNo, type Reader } from "./read";
import { readEvent, type TimelineEvent } from "./timeline";

/** One page of a chat, as the server answered it. */
export interface PageAnswer {
  events: TimelineEvent[];
  /** Only with the newest page: the cards that wait, the used ones of this page's messages, and the finished notes she removed. */
  cards?: Card[];
  removedNoteIds?: string[];
  /** Only with the newest page: the documents with questions that wait for her. An older server names none. */
  openDecisions?: OpenDecisions[];
  /** Only with the newest page: the papers she is asked to sign. An older server names none. */
  signRequests?: OpenSignRequest[];
  /** Only with the newest page: where its papers stand. A server of before statuses names none. */
  papers?: PaperOnPage[];
  /** Only with the newest page: where the chat's Accords stand. An older server names none. */
  accords?: AccordRecord[];
  archived?: true;
  /** What to ask the page before this one with; absent when the chat begins here. */
  before?: string;
}

/** A chat's one message. A server from before answers its newest page instead of it, which says nothing about the message. */
export type MessageAnswer = { known: true; event?: TimelineEvent } | { known: false };

/** What changed since the place asked from. `reset`: the place is of another run of the server, so anything may have. */
export interface ChangesAnswer {
  instance: string;
  seq: number;
  reset: boolean;
  conversationIds: string[];
  retryAfterMs: number;
}

export interface ComposerAnswer {
  commands: Array<{ id: string; label: string; description: string }>;
  prompts: Array<{ id: string; label: string; trigger: string; body: string }>;
  skills: ChatSkillMention[];
  catalogMissing?: true;
}

export type NewChatAnswer =
  | { unavailable: string }
  | { unavailable?: undefined; options: HubNewChatOptions; roles: Record<string, string>; machines: Record<string, string>; fork?: HubPhoneForkSource };

/** A picture, a file or an avatar, or why the server has none of it. */
export type MediaAnswer = { dataBase64: string; mimeType: string; filename?: string } | { reason: "unavailable" | "too-large" };

export interface NoticesAnswer {
  notices: HubNotice[];
  head: number;
  seen: number;
}

export interface MachineStarts {
  requests: MachineStartRequestView[];
  /** Machines being removed; absent from a server that cannot remove one from the phone. */
  removals?: string[];
}

export const readChatList: Reader<Chat[]> = (value) => isRecord(value) ? list(readChat)(value.chats) : undefined;

const handles = or(list(name), []);

const readAccord = shape<AccordRecord>({
  launchMessageId: name, artifactId: name, name, owner: name, createdAt: moment, draftAuthors: handles, submitted: handles, requiredSigners: handles, signed: handles
}, { version: shape<NonNullable<AccordRecord["version"]>>({ number: count, author: name }, { note: name }), archived: yes });

export const readPage: Reader<PageAnswer> = (value) => {
  const events = isRecord(value) ? list(readEvent)(value.events) : undefined;
  if (!isRecord(value) || !events) return undefined;
  const page = isRecord(value.page) ? value.page : {};
  const cards = list(readCard)(value.cards);
  const removedNoteIds = list(name)(value.removedNoteIds);
  const openDecisions = list(shape<OpenDecisions>({ artifactId: name, version: count, open: count }, {}))(value.openDecisions);
  const signRequests = readSignRequests(value.signRequests);
  const papers = readPapersOnPage(value.papers);
  const accords = list(readAccord)(value.accords);
  const before = page.hasMoreBefore === true ? name(page.beforeMessageId) ?? events[0]?.id : undefined;
  return {
    events,
    ...(cards ? { cards } : {}),
    ...(removedNoteIds ? { removedNoteIds } : {}),
    ...(openDecisions?.length ? { openDecisions } : {}),
    ...(signRequests?.length ? { signRequests } : {}),
    ...(papers?.length ? { papers } : {}),
    ...(accords?.length ? { accords } : {}),
    ...(value.archived === true ? { archived: true } : {}),
    ...(before ? { before } : {})
  };
};

export const readMessage: Reader<MessageAnswer> = (value) => {
  const page = readPage(value);
  if (!page || !isRecord(value)) return undefined;
  if (!name(value.message)) return { known: false };
  const event = page.events[0];
  return { known: true, ...(event ? { event } : {}) };
};

export const readProgress: Reader<TimelineEvent[]> = (value) => readPage(value)?.events;

export const readChanges = shape<ChangesAnswer>({
  instance: name,
  seq: count,
  reset: or(yesOrNo, false),
  conversationIds: or(list(name), []),
  retryAfterMs: or(count, 0)
}, {});

export const readComposer = shape<ComposerAnswer>({
  commands: or(list(shape<ComposerAnswer["commands"][number]>({ id: name, label: name, description: or(words, "") }, {})), []),
  prompts: or(list(shape<ComposerAnswer["prompts"][number]>({ id: name, label: name, trigger: or(words, ""), body: words }, {})), []),
  skills: or(list((value) => isRecord(value) && name(value.skillId) && name(value.frontmatterName) ? asSent<ChatSkillMention>()(value) : undefined), [])
}, { catalogMissing: yes });

const names: Reader<Record<string, string>> = (value) =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : undefined;

export const readNewChat: Reader<NewChatAnswer> = (value) => {
  if (!isRecord(value)) return undefined;
  const unavailable = name(value.unavailable);
  if (unavailable) return { unavailable };
  const options = value.options;
  if (!isRecord(options) || !isRecord(options.assistant)) return undefined;
  const fork = asSent<HubPhoneForkSource>()(value.fork);
  return {
    options: { ...options as unknown as HubNewChatOptions, projects: list(asSent<HubNewChatOptions["projects"][number]>())(options.projects) ?? [], members: list(asSent<HubNewChatOptions["members"][number]>())(options.members) ?? [] },
    roles: names(value.roles) ?? {},
    machines: names(value.machines) ?? {},
    ...(fork ? { fork } : {})
  };
};

export const readMedia: Reader<MediaAnswer> = (value) => {
  if (!isRecord(value)) return undefined;
  const dataBase64 = words(value.dataBase64);
  if (dataBase64 === undefined) return { reason: value.reason === "too-large" ? "too-large" : "unavailable" };
  const filename = name(value.filename);
  return { dataBase64, mimeType: name(value.mimeType) ?? "application/octet-stream", ...(filename ? { filename } : {}) };
};

/** A kind this app does not know is told as a reply: something came in that chat. */
const readNotice = shape<HubNotice>({
  seq: count,
  conversationId: words,
  kind: or(oneOf("reply", "approval", "machine"), "reply"),
  title: or(words, ""),
  body: or(words, ""),
  createdAt: or(moment, "")
}, { messageId: name, threadRootId: name });

export const NOTICES_PATH = "/v1/phone/notices";
export const SEEN_PATH = "/v1/phone/seen";

export const readNotices = shape<NoticesAnswer>({ notices: or(list(readNotice), []), head: or(count, 0), seen: or(count, 0) }, {});

/** This phone is on the server's list now. */
export const readEnrolled = shape<HubPhoneEnrollResponse>({
  ok: yes,
  hubId: name,
  deviceId: name,
  scope: (value) => isHubPhoneScope(value) ? value : undefined,
  certificate: asSent<HubPhoneCertificate>(),
  protocol: count
}, {});

/** The server did what was asked and has nothing to add. */
export const readDone: Reader<true> = (value) => isRecord(value) ? yes(value.ok) : undefined;

export const readWake = shape<{ started: boolean; message: string }>({ started: yesOrNo, message: or(words, "") }, {});

/** The alerts answer a refusal, too, as something that went well (HubAlertResult). */
export const readAlert: Reader<{ value: unknown } | { refused: string; code?: string }> = (value) => {
  if (!isRecord(value)) return undefined;
  if (value.ok === true) return { value: value.value };
  return isRecord(value.error) ? { refused: name(value.error.message) ?? "No reason was given.", code: name(value.error.code) } : undefined;
};

export const readCallFrom = shape<UrgentAlertCallFrom>({}, { from: name });

export const readMachines: Reader<HubMachineStatus[]> = (value) => isRecord(value) ? list(shape<HubMachineStatus>({
  machineId: name,
  name: or(words, ""),
  waking: or(yesOrNo, false),
  canWake: or(yesOrNo, false)
}, { lastSeenAt: moment, wakeError: name }))(value.machines) : undefined;

export const readMachineStarts: Reader<MachineStarts> = (value) => {
  if (!isRecord(value)) return undefined;
  const requests = list(shape<MachineStartRequestView>({
    requestId: name,
    deviceId: name,
    machineName: or(words, ""),
    requestedAt: or(moment, ""),
    address: or(words, ""),
    addressChanged: or(yesOrNo, false),
    startHash: name
  }, { lastAddress: name, lastSeenAt: moment, confirmedAt: moment, online: yesOrNo }))(value.requests);
  const removals = list((item) => isRecord(item) ? name(item.deviceId) : undefined)(value.removals);
  return requests && { requests, ...(removals ? { removals } : {}) };
};

/** No `artifact`: the server has no such document any more. A document missing a part is not one this app can show. */
export const readArtifact: Reader<Pick<HubArtifactResponse, "artifact" | "openComments">> = (value) => {
  if (!isRecord(value)) return undefined;
  if (value.artifact === undefined) return {};
  const artifact = value.artifact;
  if (!isRecord(artifact) || !isRecord(artifact.record)) return undefined;
  const rows = <K extends keyof HubArtifactState>(key: K): HubArtifactState[K] => (Array.isArray(artifact[key]) ? artifact[key] : []) as HubArtifactState[K];
  return {
    openComments: count(value.openComments),
    artifact: {
      record: artifact.record as unknown as HubArtifactState["record"],
      revisions: rows("revisions"),
      projection: rows("projection"),
      signatures: rows("signatures"),
      sources: rows("sources"),
      drafts: rows("drafts")
    }
  };
};

export const readRevision: Reader<HubArtifactRevisionResponse> = (value) => {
  if (!isRecord(value)) return undefined;
  const revision = value.revision;
  return isRecord(revision) && typeof revision.content === "string" ? { revision: revision as unknown as NonNullable<HubArtifactRevisionResponse["revision"]> } : {};
};

/** What the server said of each operation sent to it. One it said nothing readable about is left out: it is asked again. */
export const readOpResults: Reader<HubOpResult[]> = (value) => isRecord(value) ? list<HubOpResult>((result) => {
  if (!isRecord(result)) return undefined;
  const opId = name(result.opId);
  if (!opId) return undefined;
  if (result.status === "rejected") return { opId, status: "rejected", reason: name(result.reason) ?? "No reason was given." };
  return result.status === "accepted" || result.status === "duplicate" ? { opId, status: result.status, seq: count(result.seq) ?? 0 } : undefined;
})(value.results) : undefined;
