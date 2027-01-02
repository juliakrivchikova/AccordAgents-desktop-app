import { createStore, keepSame, type ReadableStore } from "../data/store";
import { failureOf, needsPairing, nextPause, type Failure } from "../protocol/failures";
import type { Database } from "../storage/database";
import { isKind, isOwed, withoutSecrets, type NewEntry, type QueueEntry } from "./entry";
import { sendOwed, type SendDeps } from "./send";

const SENT_KEPT_MS = 7 * 24 * 60 * 60_000;

export interface QueueState {
  /** All she did, until a week after it was answered, in no order. */
  entries: readonly QueueEntry[];
  /** Why the last attempt failed; absent once one gets through. */
  failure?: Failure;
}

export interface Queue {
  state: ReadableStore<QueueState>;
  /** Keeps what she did and sends it. Resolves once it is on disk: only then may the screen let go of what she typed. */
  add(entries: NewEntry[]): Promise<void>;
  /** Tries now, and the pauses start over: on a return to the app, and when the network is back. */
  send(): void;
}

type QueueDeps = Pick<SendDeps, "server" | "hubServer" | "handlesOf" | "log"> & { database: Database; isVisible(): boolean };

export const createQueue = (deps: QueueDeps): Queue & { load(): Promise<void>; stop(): void } => {
  const state = createStore<QueueState>({ entries: [] });
  let stopped = false;
  let sending = false;
  let sendAgain = false;
  let pause = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const show = (changed: readonly QueueEntry[]): void => {
    const ids = new Set(changed.map((entry) => entry.eventId));
    state.set({ ...state.get(), entries: [...state.get().entries.filter((entry) => !ids.has(entry.eventId)), ...changed] });
  };

  const change: SendDeps["change"] = async (eventId, apply) => {
    const changed = await deps.database.write(["outbox"], async (transaction) => {
      const kept = await transaction.get("outbox", eventId);
      if (!kept || !isOwed(kept)) return kept;
      const next = withoutSecrets({ ...apply(kept), updatedAt: new Date().toISOString() });
      transaction.put("outbox", next);
      return next;
    });
    if (changed) show([changed]);
    // Gone from the phone (it was paired anew in another tab): kept here, it would be sent over and over.
    else state.set({ ...state.get(), entries: state.get().entries.filter((entry) => entry.eventId !== eventId) });
  };

  const attempt = async (): Promise<Failure | undefined> => {
    try {
      return await sendOwed({ ...deps, change, entries: () => state.get().entries, isStopped: () => stopped });
    } catch (error) {
      // The attempt itself failed (the phone's database, say), not one entry's sending.
      const failure = failureOf(error);
      for (const entry of state.get().entries.filter(isOwed)) deps.log.note(entry, failure);
      return failure;
    }
  };

  const run = async (): Promise<void> => {
    clearTimeout(timer);
    const last = state.get().failure;
    // Nothing goes from a phone that has to be paired again, however often she returns to the app.
    if (last && needsPairing(last)) return;
    if (sending) {
      sendAgain = true;
      return;
    }
    sending = true;
    let failure: Failure | undefined;
    do {
      sendAgain = false;
      failure = await attempt();
    } while (sendAgain && !(failure && needsPairing(failure)));
    sending = false;
    const { entries } = state.get();
    if (failure !== last) state.set(failure ? { entries, failure } : { entries });
    if (stopped || !entries.some(isOwed) || (failure && needsPairing(failure))) return;
    pause = nextPause(pause);
    // An app in the background is not open: `send` tries as soon as it is back.
    timer = setTimeout(() => {
      if (deps.isVisible()) void run();
    }, pause);
  };

  const send = (): void => {
    pause = 0;
    void run();
  };

  return {
    state,
    send,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
    load: async () => {
      const cutoff = Date.now() - SENT_KEPT_MS;
      const isOver = (entry: QueueEntry): boolean => !isOwed(entry) && Date.parse(entry.updatedAt) < cutoff;
      const entries = await deps.database.write(["outbox"], async (transaction) => {
        const all = await transaction.all("outbox");
        for (const entry of all.filter(isOver)) transaction.remove("outbox", entry.eventId);
        // The app before this one kept what she typed in the answers it sent.
        const kept = all.filter((entry) => !isOver(entry)).map((entry) => {
          const cleaned = keepSame(entry, withoutSecrets(entry));
          if (cleaned !== entry) transaction.put("outbox", cleaned);
          return cleaned;
        });
        // One without `ops: 3` is from an app before 1.11.4, in a shape no server takes now.
        return kept.filter((entry) => entry.ops === 3);
      });
      show(entries);
    },
    add: async (added) => {
      const { entries } = state.get();
      const newest = Math.max(0, ...entries.map((entry) => entry.order));
      const written = added.map((entry, index): QueueEntry => ({
        ...entry,
        order: Math.max(newest + 1, Date.now() * 1000) + index,
        status: "queued",
        attempts: 0,
        updatedAt: entry.createdAt,
        hub: true,
        hubServer: deps.hubServer,
        ops: 3
      }));
      const answered = new Set(written.map(questionOf));
      // An answer to the same card or question that has not gone yet: only the later one counts.
      const replaced = entries.filter((entry) => isOwed(entry) && questionOf(entry) !== undefined && answered.has(questionOf(entry)))
        .map((entry): QueueEntry => withoutSecrets({ ...entry, status: "superseded" }));
      // A message she takes back from everyone it is for before it has gone does not go, nor does its line about a name in it. Her
      // Stops go all the same: an attempt whose answer never came may have brought it there.
      const takenBack = entries.filter((entry) => isOwed(entry) && isKind(entry, "message.created") && isTakenBack(entry, [...entries, ...written])).map((entry) => entry.eventId);
      const withdrawn = entries.filter((entry) => isOwed(entry) && [entry.eventId, entry.dependsOn].some((id) => id !== undefined && takenBack.includes(id)))
        .map((entry): QueueEntry => ({ ...entry, status: "superseded" }));
      const changed = [...replaced, ...withdrawn, ...written];
      await deps.database.write(["outbox"], (transaction) => changed.forEach((entry) => transaction.put("outbox", entry)));
      show(changed);
      send();
    }
  };
};

/** What an answer of hers is to: a card, or a question of a paper. */
const questionOf = (entry: QueueEntry): string | undefined => {
  if (isKind(entry, "card.answer")) return entry.payload.cardId;
  if (!isKind(entry, "paper.act") || entry.payload.op !== "artifact.answer") return undefined;
  return `${entry.payload.artifactId} ${entry.payload.request.decisionId}`;
};

/** Not by a Stop of the member itself, which leaves it her messages. */
const isTakenBack = ({ eventId, hubDelivery }: QueueEntry, entries: readonly QueueEntry[]): boolean => {
  const stopped = new Set(entries.filter((entry) => isKind(entry, "turn.stop")).filter(({ status, payload }) => status !== "refused" && payload.messageId === eventId && !payload.sendNow && !payload.memberStop)
    .map(({ payload }) => payload.participantId));
  return stopped.size > 0 && Boolean(hubDelivery?.targets.every((id) => stopped.has(id)));
};
