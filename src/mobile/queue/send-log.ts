import { answerText } from "../../shared/decisionCards";
import type { Chat } from "../protocol/chats";
import type { Failure } from "../protocol/failures";
import type { Database } from "../storage/database";
import type { LocalStore } from "../storage/local";
import { createStore, type ReadableStore } from "../data/store";
import { actorIn, namesIn } from "../view/names";
import { isOwed, type EntryKind, type NewEntry, type PaperAct, type QueueEntry } from "./entry";
import { isPicture } from "./message";

/** The log keeps so many, the newest. */
export const KEPT_FAILURES = 200;
const TEXT_MAX_CHARS = 80;

/** Something that did not get through, in the record of the old app, which keeps one for every try. */
export interface SendFailure {
  /** Given by the database as it is written. */
  id?: number;
  entryId?: string;
  kind: EntryKind;
  conversationId: string;
  chatTitle?: string;
  /** What it was, short. */
  text: string;
  cause: Failure["cause"] | "refused";
  reason: string;
  attempt?: number;
  /** The last try that failed this way. */
  at: string;
  /** How many there were, and the first of them: absent where there was one. */
  count?: number;
  firstAt?: string;
  /** A chat that could not be started, once she had left the screen it was started from. */
  notStarted?: boolean;
}

export interface SendLog {
  /** The newest first, by the first try of each. */
  failures: ReadableStore<readonly SendFailure[]>;
  note(what: NewEntry | Unqueued, failure: Pick<SendFailure, "cause" | "reason" | "attempt" | "notStarted">): void;
  /** The log is before her: the header points at it no more, unless something still waits. */
  markSeen(): void;
  seenAt: ReadableStore<string>;
}

/** What did not come to an entry: a Stop whose turn the phone cannot name, a chat that could not be started. `text`: what it was, short. */
export type Unqueued = Pick<SendFailure, "kind" | "conversationId" | "text">;

type ChatOf = (conversationId: string) => Chat | undefined;

export const createSendLog = (deps: { database: Database; local: LocalStore; chatOf: ChatOf }): SendLog & { load(): Promise<void> } => {
  const failures = createStore<readonly SendFailure[]>([]);
  const kept = deps.local.read("sendLogSeenAt");
  const seenAt = createStore(typeof kept === "string" ? kept : "");
  return {
    failures,
    seenAt,
    load: async () => failures.set((await deps.database.read(["sendFailures"], (transaction) => transaction.all("sendFailures"))).reduce(withTry, [])),
    note: (what, failure) => {
      const { kind, conversationId } = what;
      const chat = deps.chatOf(conversationId);
      const text = "text" in what ? what.text : textOf(what, chat);
      const record: SendFailure = {
        ...("eventId" in what ? { entryId: what.eventId } : {}),
        kind,
        conversationId,
        ...(chat?.title ? { chatTitle: chat.title } : {}),
        text: text.length > TEXT_MAX_CHARS ? `${text.slice(0, TEXT_MAX_CHARS - 1)}…` : text,
        ...failure,
        at: new Date().toISOString()
      };
      failures.set(withTry(failures.get(), record).slice(0, KEPT_FAILURES));
      // Nothing waits for it: a database in trouble must not hold the sending too.
      deps.database.write(["sendFailures"], async (transaction) => {
        const rows = (await transaction.all("sendFailures")).reverse();
        const next = withTry(rows, record);
        next.filter((row) => !rows.includes(row)).forEach((row) => transaction.put("sendFailures", row));
        next.slice(KEPT_FAILURES).forEach(({ id }) => transaction.remove("sendFailures", id!));
      }).catch((error: unknown) => console.warn("The send log was not written.", error));
    },
    markSeen: () => {
      if (!unseenIn(failures.get(), seenAt.get())) return;
      const now = new Date().toISOString();
      seenAt.set(now);
      deps.local.write("sendLogSeenAt", now);
    }
  };
};

/** Why the header points at the log: something still fails to go, or she has not seen that something was not taken. */
export const pointsAtLog = (entries: readonly QueueEntry[], failures: readonly SendFailure[], seenAt: string): "failing" | "not-started" | "refused" | undefined => {
  if (entries.some((entry) => isOwed(entry) && entry.failedAt)) return "failing";
  const unseen = unseenIn(failures, seenAt);
  return unseen && (unseen.notStarted ? "not-started" : "refused");
};

/** The newest one that will not go by itself, unless she has seen it. */
const unseenIn = (failures: readonly SendFailure[], seenAt: string): SendFailure | undefined =>
  failures.find((failure) => (failure.notStarted || failure.cause === "refused") && failure.at > seenAt);

/** One more try. It joins an earlier one of the same thing that failed the same way, which stays where it stands: what still fails would push the refusals out, and move under her eyes. */
const withTry = (rows: readonly SendFailure[], failed: SendFailure): SendFailure[] => {
  const same = rows.find((row) => row.entryId !== undefined && row.entryId === failed.entryId && row.reason === failed.reason);
  if (!same) return [failed, ...rows];
  const joined = { ...same, ...failed, id: same.id, count: (same.count ?? 1) + (failed.count ?? 1), firstAt: same.firstAt ?? same.at };
  return rows.map((row) => row === same ? joined : row);
};

const paperActText = (act: PaperAct): string => {
  switch (act.op) {
    case "artifact.answer":
      return act.request.answer ? `Answer in a paper: ${answerText(act.request.answer)}` : "Take back an answer in a paper";
    case "artifact.publishDraft":
      return "Publish a paper";
    case "artifact.sign":
      return "Sign a paper";
    case "artifact.signable":
      return `Turn Signable ${act.request.signable ? "on" : "off"}`;
    case "artifact.declineSign":
      return "Not now, to a request to sign";
    case "artifact.decide":
      return `${act.request.accept ? "Accept" : "Decline"} a change of a paper`;
  }
};

const textOf = (entry: NewEntry, chat: ReturnType<ChatOf>): string => {
  const title = chat?.title ? `“${chat.title}”` : "a chat";
  switch (entry.kind) {
    case "message.created": {
      const words = entry.payload.content.replace(/\s+/g, " ").trim();
      if (words) return words;
      return entry.payload.attachments?.every(isPicture) ? "A picture" : "An attachment";
    }
    case "message.system":
      return entry.payload.message.content;
    case "turn.stop":
    case "request.stop": {
      const { participantId } = entry.payload;
      const member = chat?.members?.find((item) => item.id === participantId);
      const action = entry.kind === "turn.stop" && entry.payload.sendNow ? "Send now" : "Stop";
      return chat && member ? `${action} ${actorIn(namesIn(chat), `@${member.handle}`)}`.trim() : action;
    }
    case "turn.edit":
      return "Edit a queued message";
    case "card.answer":
      return entry.payload.label || "Your answer";
    case "conversation.create":
      return entry.payload.conversation.title;
    case "message.remove":
      return "Dismiss a finished-answering note";
    case "paper.act":
      return paperActText(entry.payload);
    case "conversation.pin":
      return `${entry.payload.pinned ? "Pin" : "Unpin"} ${title}`;
    case "conversation.view":
      return `Show ${title} in the ${entry.payload.view === "classic" ? "Classic" : "Sessions"} view`;
  }
};
