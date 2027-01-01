import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { confirmedWords, lockedChangeLine } from "../../shared/confirmedChange";
import { sha256Hex } from "../../shared/hubDeviceClient";
import { allowsLockedChange, askedCards } from "../../shared/lockedChange";
import { answersToSend } from "../../shared/paperStatus";
import type { ArtifactFile, DecisionCard, PaperBlocker, PaperSummary } from "../../shared/types";
import { usePhone } from "../app/nav";
import type { DraftPlace, Pick as Picked } from "../data/drafts";
import { PRESENCE_NAME } from "../data/presence";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { AnswerError, failureOf } from "../protocol/failures";
import { isOwed, type PaperAct } from "../queue/entry";
import { actOnPaper, sendMessage, stopTurn } from "../queue/operations";
import type { Queue } from "../queue/queue";
import { addresseeOf, allowedChanges, byMember, questionKey, withDecision, type Decision } from "../view/decisions";
import { memberNamed } from "../view/names";
import { answersNow, answersOf, areAnswersIn, decisionsNow, footOf, inOneMessage, leftOver, owedOf, pressOnItsWay, progressOf, refusalSince, saysNow, signableNow, toSave, type AnswerNow, type Foot, type Resent } from "../view/paper";
import { notesOf } from "../view/timeline";
import { readDocument, readRevision, type FoundDocument } from "./read-document";
import type { Answering, Deciding } from "./use-deciding";

/** A stop in typing so long is when the paper gets her words. */
const TYPED_MS = 600;
/** So long her server may take to have all she did, while she waits to sign. */
const TAKEN_MS = 20_000;

const LABELS: Record<Foot["act"], string> = { send: "Send all", "send-and-sign": "Send and sign", publish: "Publish", sign: "Sign" };

/** What the strip above the text does not say: the open questions are counted there. */
const missingText = (missing: readonly PaperBlocker[]): string | undefined => {
  const pictures = missing.flatMap((blocker) => (blocker.kind === "picture" ? blocker.name : []));
  return pictures.length > 0 ? `Missing ${pictures.length === 1 ? "picture" : "pictures"}: ${pictures.join(", ")}` : undefined;
};

export interface PaperAnswering extends Answering {
  signable: { on: boolean; change?: (on: boolean) => void };
}

/**
 * A paper that stands somewhere (PaperSummary): her picks go into it at once,
 * where every device of hers has them and nobody is woken, and one button
 * under the text sends them, publishes the Draft or signs the version.
 */
export const usePaper = (found: FoundDocument, paper: PaperSummary, chat: Chat): PaperAnswering => {
  const { data, documents, drafts, presence, queue, rows, server } = usePhone();
  const { state: { record }, version, content = "", marks, readAt } = found;
  const { id, headVersion } = record;
  const { locks, files } = marks;
  /** A newer text is there: her answers go to that one, and this one is only read, or signed while it is in force. */
  const isOlder = version !== headVersion;
  const place: DraftPlace = `document:${id}`;
  const draft = useStore(drafts.all, (all) => all[place]);
  const { entries } = useStore(queue.state);
  const cards = useMemo(() => askedCards(content, locks, PRESENCE_NAME), [content, locks]);
  const decisions = useMemo(() => decisionsNow(cards, answersNow(cards, marks.decisions, isOlder ? [] : entries, id, readAt), isOlder ? undefined : draft), [cards, marks, isOlder, entries, id, readAt, draft]);
  const signed = useSigned(found, paper);
  const [openedAt] = useState(() => new Date().toISOString());
  const [isActing, setActing] = useState(false);
  const isRead = Boolean(record.archivedAt) || isOlder;

  const act = useCallback((did: PaperAct): Promise<void> => queue.add(actOnPaper(chat.id, did)), [queue, chat.id]);
  const fail = useCallback((what: string, error: unknown): void => drafts.change(place, { problem: `${what} ${failureOf(error).reason}` }), [drafts, place]);

  const now = useRef({ found, cards });
  now.current = { found, cards };
  const answerNow = useCallback((card: DecisionCard): AnswerNow => {
    const { marks: { decisions: known }, readAt: at } = now.current.found;
    return answersNow([card], known, queue.state.get().entries, id, at)[0]!;
  }, [queue, id]);
  const saving = useRef(Promise.resolve());
  /** Gives the paper every pick it does not have yet, one after another. */
  const save = useCallback((): Promise<void> => {
    const each = async (): Promise<void> => {
      for (const card of now.current.cards) {
        const key = questionKey(card);
        const pick = drafts.all.get()[place]?.picks?.[key];
        if (!pick || pick.saved !== undefined) continue;
        const { saved, answer: given } = toSave(card, pick, answerNow(card));
        if (given !== undefined) await act({ op: "artifact.answer", artifactId: id, request: { decisionId: card.id, question: card.question, answer: given } });
        // She may have gone on typing meanwhile: then the next stop saves it.
        const picks = drafts.all.get()[place]?.picks;
        if (picks?.[key] === pick) drafts.change(place, { picks: { ...picks, [key]: { ...pick, saved } } });
      }
    };
    saving.current = saving.current.then(each).catch((error: unknown) => fail("Not saved.", error));
    return saving.current;
  }, [drafts, place, id, act, fail, answerNow]);

  const timer = useRef<ReturnType<typeof setTimeout>>();
  const change = useCallback((decision: Decision, picked: Partial<Picked>): void => {
    const { card } = decision;
    drafts.change(place, withDecision(drafts.all.get()[place], decision, { ...picked, over: saysNow(card, answerNow(card)) }));
    clearTimeout(timer.current);
    timer.current = undefined;
    if (picked.own === undefined) void save();
    else timer.current = setTimeout(() => void save(), TYPED_MS);
  }, [drafts, place, save, answerNow]);
  // What she was still at as the app was closed. Before the first picture: a pick that counts no more is never seen.
  useLayoutEffect(() => {
    if (isRead) return;
    const picks = { ...drafts.all.get()[place]?.picks };
    const left = now.current.cards.flatMap((card) => {
      const key = questionKey(card);
      const pick = picks[key];
      if (!pick || pick.saved !== undefined) return [];
      const does = leftOver(card, pick, answerNow(card));
      if (does === "drop") delete picks[key];
      return does;
    });
    if (left.includes("drop")) drafts.change(place, { picks });
    if (left.includes("save")) void save();
    const leave = (): void => {
      if (timer.current === undefined) return;
      clearTimeout(timer.current);
      timer.current = undefined;
      void save();
    };
    const hide = (): void => { if (document.visibilityState === "hidden") leave(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      leave();
    };
  }, [drafts, place, save, answerNow, isRead]);

  const deciding = useMemo((): Deciding => ({
    of: (card) => decisions.find((decision) => decision.card.id === card.id),
    ...(isRead ? {} : { change })
  }), [decisions, isRead, change]);

  const to = addresseeOf(record, chat);
  const recipient = (asker: string | undefined): string | undefined => (asker && memberNamed(chat, asker)?.id) ?? to;

  /** The paper as her server has it once it has all her answers: what she publishes or signs is that one. */
  const settled = async (): Promise<FoundDocument> => {
    await allTaken(queue, id);
    const fresh = await readDocument(server, id, found);
    if (fresh === "gone") throw new AnswerError("This paper is no longer on your server.");
    return fresh;
  };
  /** The Draft her answers made, while it says what she has before her. */
  const draftToSign = async (): Promise<{ headVersion: number; versionEventId: string }> => {
    const { state: { record: fresh }, reading, content: text } = await settled();
    const isSame = reading.paper?.status === "draft" && text === content && areAnswersIn(fresh.decisions, decisions) &&
      footOf({ paper: reading.paper, version: fresh.headVersion, headVersion: fresh.headVersion, content, decisions, locks: fresh.locks, files: fresh.files }, signed)?.act === "send-and-sign";
    if (!isSame || !reading.head) throw new AnswerError("The paper has changed since. Look at it again.");
    return { headVersion: fresh.headVersion, versionEventId: reading.head.versionEventId };
  };
  /** What she sends, in place of what its members have not read yet. */
  const unreadWith = async (messages: ReturnType<typeof byMember>): Promise<Resent[]> => {
    const now = (isHeard: boolean): Resent[] => messages.map((message) => {
      const { entries: sent } = queue.state.get();
      const notes = notesOf({ chat, rows: rows.get(), apart: documents.get().apart, entries: sent, memberId: message.targetParticipantIds?.[0], now: Date.now() });
      return inOneMessage(message, sent, (entry) => (isHeard || isOwed(entry) ? notes[entry.eventId]?.queued?.asked ?? notes[entry.eventId]?.unsent ?? [] : []));
    });
    const here = now(false);
    if (now(true).every(({ replaces }, index) => replaces.length === here[index]!.replaces.length)) return here;
    // What her server has is taken back only while it says so this moment: later, that would stop a member at work on it.
    await data.readNewest(chat.id);
    return now(data.opened.get()[chat.id]?.newest.state !== "failed");
  };
  const send = async (signs: boolean): Promise<void> => {
    const changes = allowedChanges(decisions);
    // First: the system opens its window only straight from her tap.
    const confirmation = changes.length === 0 ? undefined
      : await presence.confirm(await Promise.all(changes.map(async (asked) => lockedChangeLine(id, asked, await sha256Hex(confirmedWords(asked))))));
    await save();
    const picked = drafts.all.get()[place];
    const signing = signs ? await draftToSign() : undefined;
    // Her answers stand in the Draft; where there was none, they have begun the next version's.
    const answered = signing?.headVersion ?? (paper.status === "draft" ? headVersion : headVersion + 1);
    const comments = answersToSend({ artifactId: id, name: record.name, version: answered, draft: true, content, decisions: answersOf(decisions, new Date().toISOString()), locks }, recipient, () => crypto.randomUUID())
      .map((comment) => (confirmation && allowsLockedChange(comment.place) ? { ...comment, confirmation } : comment));
    const resent = await unreadWith(byMember(comments));
    const last = resent.filter(({ message }) => message).at(-1);
    await queue.add(resent.flatMap((one) => [...one.replaces.flatMap((turn) => stopTurn(chat.id, turn)), ...(one.message ? sendMessage(chat, rows.get(), {
      ...one.message, sentAll: true,
      ...(signing && one === last ? { papersSent: [{ artifactId: id, versionEventId: signing.versionEventId, sign: true }] } : {})
    }) : [])]));
    // What she went on typing meanwhile stays.
    drafts.clear(place, picked);
  };
  const press = async ({ act: does }: Foot): Promise<void> => {
    const { head } = found.reading;
    if (!head) return;
    if (does === "send" || does === "send-and-sign") return send(does === "send-and-sign");
    await act(does === "publish"
      ? { op: "artifact.publishDraft", artifactId: id, request: { versionEventId: head.versionEventId } }
      : { op: "artifact.sign", artifactId: id, request: { version, versionEventId: head.versionEventId, contentHash: head.contentHash } });
  };

  const isPressed = useRef(false);
  const run = async (foot: Foot): Promise<void> => {
    // A second tap before it is on the disk, or while the system asks for her face, is the same tap.
    if (isPressed.current) return;
    isPressed.current = true;
    setActing(true);
    drafts.change(place, { problem: undefined });
    try {
      await press(foot);
      // The keyboard has nothing left to do, and would stand over the paper.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    } catch (error) {
      fail(foot.act === "publish" ? "Not published." : foot.act === "sign" ? "Not signed." : "Not sent.", error);
    } finally {
      isPressed.current = false;
      setActing(false);
    }
  };

  const { open, answered } = progressOf(decisions);
  const isSignable = signableNow(paper, entries, id, readAt);
  const foot = footOf({ paper: { ...paper, signable: isSignable }, version, headVersion, content, decisions, locks, files }, signed);
  const isGiven = decisions.some(({ given }) => given);
  // Until the paper is read with what she did, the button stays what she pressed: there is something new to send, or it is done.
  const pressed = isGiven ? undefined : pressOnItsWay(entries, id, readAt);
  const owed = isGiven ? [] : owedOf(entries, id);
  const isStuck = owed.some(({ failedAt }) => failedAt !== undefined);
  const isWaiting = !isStuck && (pressed !== undefined || owed.length > 0);
  const shown = pressed ?? foot?.act;
  const missing = foot?.act === "publish" && !pressed ? foot.missing : [];
  const problem = draft?.problem ?? refusalSince(entries, id, openedAt);

  return {
    deciding,
    ...(isRead ? {} : { open, answered }),
    ...(record.archivedAt || found.content === undefined || !shown || (shown !== "sign" && shown !== "publish" && !to) ? {} : {
      foot: {
        label: LABELS[shown],
        busy: isActing || isWaiting,
        disabled: isStuck || missing.length > 0,
        note: isStuck ? "Waiting to send" : missingText(missing),
        press: () => (foot && !isWaiting ? run(foot) : Promise.resolve())
      }
    }),
    problem,
    signable: {
      on: isSignable,
      // Until it has a text its server takes no change of that.
      ...(isRead || found.content === undefined ? {} : { change: (on: boolean) => void act({ op: "artifact.signable", artifactId: id, request: { signable: on } }).catch((error: unknown) => fail("Not changed.", error)) })
    }
  };
};

/** Waits until her server has all she did to the paper, or says why it does not. */
const allTaken = (queue: Pick<Queue, "state" | "send">, artifactId: string): Promise<void> => new Promise((resolve, reject) => {
  const before = queue.state.get().failure;
  const end = (): void => {
    stop();
    clearTimeout(timer);
  };
  const look = (): void => {
    const { entries, failure } = queue.state.get();
    const isTaken = owedOf(entries, artifactId).length === 0;
    if (!isTaken && (!failure || failure === before)) return;
    end();
    if (isTaken) resolve();
    else reject(new AnswerError(failure!.reason));
  };
  const stop = queue.state.subscribe(look);
  const timer = setTimeout(() => {
    end();
    reject(new AnswerError("Your server has not answered."));
  }, TAKEN_MS);
  queue.send();
  look();
});

type Signed = { content: string; files?: readonly ArtifactFile[] };

/** The text and the files of the version she signed last, to tell whether a Draft says anything else. */
const useSigned = ({ state: { record }, marks: { files }, reading: { head }, content }: FoundDocument, { signable, signedByUser }: PaperSummary): Signed | undefined => {
  const { server } = usePhone();
  const [read, setRead] = useState<Signed & { of: string }>();
  const wanted = signable ? signedByUser?.versionEventId : undefined;
  const isHead = wanted !== undefined && wanted === head?.versionEventId;
  const isRead = read?.of === wanted;
  // Kept for when her next answer puts a Draft in its place.
  if (isHead && !isRead && content !== undefined) setRead({ of: wanted, content, files });
  useEffect(() => {
    if (!wanted || isHead || isRead) return;
    let isWanted = true;
    // Not read, her button only sends.
    readRevision(server, record.id, wanted).then(({ content: text, marks }) => { if (isWanted) setRead({ of: wanted, content: text, files: marks?.files }); }, () => undefined);
    return () => { isWanted = false; };
  }, [server, record.id, wanted, isHead, isRead]);
  return isRead ? read : undefined;
};
