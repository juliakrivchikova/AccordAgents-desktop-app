import type { HubConversationFields, HubOp } from "../../shared/hubOps";
import type {
  AnswerDecisionRequest, ChatComment, ChatMessage, ChatSkillMention, ChatViewMode, DecidePaperChangeRequest, DeclinePaperSignatureRequest, PaperSent, PublishPaperRequest,
  SetPaperSignableRequest, SignArtifactRequest
} from "../../shared/types";

/** A picture or a file that waits to go up with its message. */
export interface PendingFile {
  /** Named as she sends it, and the same on the server's copy: what she sees does not turn into another picture. An earlier app gave none. */
  id?: string;
  kind?: "file";
  dataBase64: string;
  mimeType: string;
  filename?: string;
  width?: number;
  height?: number;
  /** The question of a card it answers; a card has several. */
  for?: string;
}

/** A turn on the server: its run there, the message it answers and the member. */
export interface TurnName {
  runId: string;
  messageId: string;
  participantId: string;
}

interface PaperRequests {
  "artifact.answer": AnswerDecisionRequest;
  "artifact.publishDraft": PublishPaperRequest;
  "artifact.sign": SignArtifactRequest;
  "artifact.signable": SetPaperSignableRequest;
  "artifact.declineSign": DeclinePaperSignatureRequest;
  "artifact.decide": DecidePaperChangeRequest;
}

/** What she does to a paper, by the server's name for it. */
export type PaperAct = { [Op in keyof PaperRequests]: { op: Op; artifactId: string; request: Omit<PaperRequests[Op], "conversationId" | "artifactId" | "name"> } }[keyof PaperRequests];

/** What each kind of entry says. `conversation.view` is written no more; an earlier app may have left one waiting. */
export interface Payloads {
  "message.created": {
    content: string;
    threadRootId?: string;
    targetParticipantIds?: string[];
    skillMentions?: ChatSkillMention[];
    attachments?: PendingFile[];
    /** Her answers to a document's questions: `content` says the same in words (commentsText). */
    comments?: ChatComment[];
    /** All she had to send, not one answer by itself. */
    sentAll?: true;
    /** The papers her server publishes and signs as it takes this message. */
    papersSent?: PaperSent[];
  };
  "message.system": { message: ChatMessage };
  "conversation.create": { conversation: HubConversationFields };
  "turn.stop": TurnName & { rowRunId?: string; memberStop?: true; sendNow?: true; waitingRunId?: string };
  "turn.edit": TurnName & { editId: string; action: "hold" | "save" | "cancel"; content?: string; attachments?: PendingFile[] };
  "request.stop": { requestMessageId: string; participantId: string };
  /** `label`: what she chose, in words; an answer from before 1.11.4, converted by the old app, has none. */
  "card.answer": { cardId: string; cardKind: "permission" | "choice"; answer: Record<string, unknown>; label?: string; attachments?: PendingFile[] };
  "message.remove": { messageId: string };
  "paper.act": PaperAct;
  "conversation.pin": { pinned: boolean; pinnedAt?: string };
  "conversation.view": { view: ChatViewMode };
}

export type EntryKind = keyof Payloads;

/** Whom a message goes to, decided at the tap from what she saw then. */
export interface Delivery {
  targets: string[];
  unknownHandles: string[];
  resolved: boolean;
  /** She wrote to exactly these members: no `@` in it adds one. */
  explicit?: true;
}

/** What an entry does, without who and when. */
export type Act = { [K in EntryKind]: { kind: K; payload: Payloads[K] } }[EntryKind];

/** Something she did, as a builder of `operations.ts` makes it: `queue.add` keeps it and sends it. */
export type NewEntry = Act & {
  /** The operation's id on the server; a message's own id too. */
  eventId: string;
  conversationId: string;
  createdAt: string;
  /** Goes only once that one is taken, and goes with it when it is refused. */
  dependsOn?: string;
  hubDelivery?: Delivery;
  /** Ready to send as it is; made later only for a message whose files have to go up first. */
  op?: HubOp;
};

/**
 * One operation of hers, in the shape the old app keeps: that app, after a way
 * back, sends what this one left, and this one what it left. `queued`: the
 * server has not answered yet; `acked`: taken; `refused`: not taken, for good;
 * `superseded`: before it went, she answered the same card again or took the
 * message back.
 */
export type QueueEntry = NewEntry & {
  order: number;
  status: "queued" | "acked" | "refused" | "superseded";
  attempts: number;
  updatedAt: string;
  hub: true;
  /** The server it was written for: it goes to no other. */
  hubServer?: string;
  ops: 3;
  ack?: { seq: number; status: "accepted" | "duplicate" };
  /** The server's reason for a refusal, or why the last attempt failed. */
  lastError?: string;
  /** When an attempt last failed; absent while none has. */
  failedAt?: string;
};

export type OfKind<Entry extends NewEntry, K extends EntryKind> = Extract<Entry, { kind: K }>;

export const isKind = <K extends EntryKind>(entry: QueueEntry, kind: K): entry is OfKind<QueueEntry, K> => entry.kind === kind;

export const isOwed = (entry: QueueEntry): boolean => entry.status === "queued";

/** What the phone keeps of an answer that goes nowhere any more: how it read. Its content can be a secret or the code of a sign-in. */
export const withoutSecrets = (entry: QueueEntry): QueueEntry => {
  if (isOwed(entry) || !isKind(entry, "card.answer")) return entry;
  const { op: _, ...kept } = entry;
  return { ...kept, payload: { ...kept.payload, answer: {} } };
};

/** How a chat began, if it was on this phone and in the last week. */
export const startOf = (entries: readonly QueueEntry[], conversationId: string): OfKind<QueueEntry, "conversation.create"> | undefined =>
  entries.filter((entry) => isKind(entry, "conversation.create")).find((entry) => entry.conversationId === conversationId);

/** A chat started here that the server does not have: not yet, or not at all, when it refused to make it. */
export const isUnmade = (entries: readonly QueueEntry[], conversationId: string): boolean => {
  const start = startOf(entries, conversationId);
  return start !== undefined && start.status !== "acked";
};
