import { isWaitingChoice } from "./chatActiveRuns";
import { taskBlockOf } from "./taskCards";
import { urgentAlertAwaitsGotIt, urgentAlertOfMessage, type UrgentAlertView } from "./urgentAlerts";
import type { ArtifactSummary, ChatAppToolApproval, ChatMessage, ChatPendingChoice, DecisionPlace, PaperSignRequest } from "./types";
import { keepsWorking } from "./userQuestions";

/**
 * Everything that waits for the User's answer, pinned above the composer in
 * the order it was asked (the User, 2026-12-13: «карточка с вопросом должна
 * быть закреплена внизу, а не теряться в таймлайне», «Всё, что ждёт
 * ответа»): a member's question or permission card, a choice card, a request
 * to sign a paper, and an urgent alert whose Got it is not pressed yet. While a card is pinned
 * nothing stands at its place in the timeline; once answered it is back
 * there, answered. Of several, one stands open and the rest are lines
 * (openAwaitingIds).
 */
export type ChatAwaitingItem =
  | { kind: "approval"; id: string; askedAt: string; approval: ChatAppToolApproval }
  | { kind: "choice"; id: string; askedAt: string; message: ChatMessage; choice: ChatPendingChoice }
  | { kind: "sign"; id: string; askedAt: string; sign: AskedSignature }
  | { kind: "alert"; id: string; askedAt: string; message: ChatMessage; alert: UrgentAlertView };

/** A member asks the User to sign a version of a paper. */
export interface AskedSignature {
  artifactId: string;
  name: string;
  /** Of a paper of another chat, where a task of this one holds it. */
  conversationId?: string;
  request: Pick<PaperSignRequest, "id" | "version" | "by" | "at"> & Partial<Pick<PaperSignRequest, "versionEventId">>;
  /** The task it holds, and the chat's newest message as that began (ChatTaskBlock). */
  taskId?: string;
  afterMessageId?: string;
}

/** The request to sign a paper that a task's card stands for. */
export function askedSignatureOf(approval: ChatAppToolApproval | undefined): AskedSignature | undefined {
  const block = taskBlockOf(approval);
  if (!approval || !block?.signs) return undefined;
  const { requestId: id, version, ...paper } = block.signs;
  return { ...paper, taskId: block.taskId, afterMessageId: block.afterMessageId, request: { id, version, by: block.handle.replace(/^@/, "").toLowerCase(), at: approval.createdAt } };
}

export const signItemId = ({ request }: AskedSignature): string => `sign:${request.id}`;

/** The requests to sign the chat's papers, each one card: the one its task raised for it as well, whether or not it is attached to one. */
function askedSignatures(papers: readonly ArtifactSummary[], approvals: readonly ChatAppToolApproval[]): AskedSignature[] {
  const byId = new Map(approvals.flatMap((approval) => askedSignatureOf(approval) ?? []).map((sign) => [sign.request.id, sign]));
  for (const { id: artifactId, name, paper, archivedAt } of papers) {
    const request = paper?.signRequest;
    if (request && !archivedAt) byId.set(request.id, { ...byId.get(request.id), artifactId, name, request });
  }
  return [...byId.values()];
}

/** `papers`: the chat's. */
export function chatAwaitingItems(messages: readonly ChatMessage[], pendingApprovals: readonly ChatAppToolApproval[], papers: readonly ArtifactSummary[] = []): ChatAwaitingItem[] {
  const items: ChatAwaitingItem[] = [
    ...pendingApprovals.filter((approval) => !askedSignatureOf(approval)).map((approval): ChatAwaitingItem => ({ kind: "approval", id: approval.id, askedAt: approval.createdAt, approval })),
    ...askedSignatures(papers, pendingApprovals).map((sign): ChatAwaitingItem => ({ kind: "sign", id: signItemId(sign), askedAt: sign.request.at, sign }))
  ];
  for (const message of messages) {
    const choice = message.metadata?.pendingChoice;
    if (choice && isWaitingChoice(message)) {
      items.push({ kind: "choice", id: `choice:${message.id}`, askedAt: choice.askedAt ?? message.createdAt, message, choice });
      continue;
    }
    const alert = urgentAlertOfMessage(message);
    if (alert && urgentAlertAwaitsGotIt(alert)) {
      items.push({ kind: "alert", id: `alert:${message.id}`, askedAt: message.createdAt, message, alert });
    }
  }
  return items.sort((left, right) => left.askedAt.localeCompare(right.askedAt));
}

/** The paper whose question a card asks, and the task it is attached to. */
export type AskedPaper = Pick<DecisionPlace, "artifactId" | "name" | "decisionId"> & { taskId: string };

export function askedPaperOf(approval: ChatAppToolApproval | undefined): AskedPaper | undefined {
  const block = taskBlockOf(approval);
  return block?.paper && { ...block.paper, taskId: block.taskId };
}

/** What one paper asks and waits for: a line above the composer that opens
 *  the paper, where the questions stand, instead of a card for each (the
 *  User, 2026-12-31). */
export interface AwaitingPaper extends Omit<AskedPaper, "decisionId"> {
  questions: readonly { decisionId: string; askedAt: string }[];
}

/** The papers among what waits, in the order they were first asked about, and the cards left.
 *  A paper on two tasks of the chat asks by a card for each: that is one question. */
export function awaitingPapers(items: readonly ChatAwaitingItem[]): { papers: AwaitingPaper[]; cards: ChatAwaitingItem[] } {
  const papers = new Map<string, AwaitingPaper>();
  const cards = items.filter((item) => {
    const asked = item.kind === "approval" ? askedPaperOf(item.approval) : undefined;
    if (!asked) return true;
    const { artifactId, name, taskId, decisionId } = asked;
    const before = papers.get(artifactId)?.questions ?? [];
    if (!before.some((question) => question.decisionId === decisionId)) papers.set(artifactId, { artifactId, name, taskId, questions: [...before, { decisionId, askedAt: item.askedAt }] });
    return false;
  });
  return { papers: [...papers.values()], cards };
}

/** Messages that are nothing but a pinned card, so no row of theirs stands in
 *  the timeline while it is pinned: a waiting urgent alert, and in the
 *  sessions view a member's waiting choice lifted onto the main timeline
 *  (`liftedCardIds`). The main session's own choice keeps its message there;
 *  only its card is pinned. */
export function chatPinnedRowIds(items: readonly ChatAwaitingItem[], liftedCardIds: ReadonlySet<string> | undefined): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind === "alert") ids.add(item.message.id);
    if (item.kind === "choice" && liftedCardIds?.has(item.message.id)) ids.add(item.message.id);
  }
  return ids;
}

/** What the User folded or opened by hand, on one device: a card opened
 *  holds until she writes again (`after`: the newest message then). */
export type CardFoldChoice = { open: false } | { open: true; after?: string };

/** Whether the User wrote in the chat after a message (`after`), among the
 *  messages loaded; one older than they are counts as written after. */
function wroteSince(messages: readonly ChatMessage[], after: string | undefined, at: string): boolean {
  const index = messages.findIndex((message) => message.id === after);
  const later = index >= 0 ? messages.slice(index + 1) : messages.filter((message) => message.createdAt > at);
  return later.some((message) => message.role === "user" && message.metadata?.hiddenFromTimeline !== true) ||
    (index < 0 && (messages[0]?.createdAt ?? at) > at);
}

/** A card that folds as the User goes on without it: one that blocks a task, a question its member works on without, and a request to sign, with a task or without. */
const foldingOf = (item: ChatAwaitingItem): { afterMessageId?: string } | undefined =>
  item.kind === "approval" ? taskBlockOf(item.approval) ?? (keepsWorking(item.approval) ? {} : undefined) : item.kind === "sign" ? item.sign : undefined;

/** Such a card folds into its line, and goes on waiting, once the User writes
 *  in the chat without answering it, on every device (the User, 2026-12-26).
 *  Any other card closes then, or is not concerned. */
function foldedByMessage(item: ChatAwaitingItem, messages: readonly ChatMessage[]): boolean {
  const folding = foldingOf(item);
  return Boolean(folding && wroteSince(messages, folding.afterMessageId, item.askedAt));
}

/**
 * Which of the cards above the composer stand open, by id: the first of
 * those not folded, the rest in lines under it, and those she opened by
 * hand. An alert is always open. A folded card never opens by itself: only
 * one never folded opens when the card before it is answered.
 */
export function openAwaitingIds(items: readonly ChatAwaitingItem[], messages: readonly ChatMessage[], choices: ReadonlyMap<string, CardFoldChoice>): ReadonlySet<string> {
  const open = new Set(items.filter((item) => item.kind === "alert").map((item) => item.id));
  let first: string | undefined;
  let byHand = false;
  for (const item of items) {
    if (item.kind === "alert") continue;
    const choice = choices.get(item.id);
    if (choice && !choice.open) continue;
    if (choice ? foldingOf(item) && wroteSince(messages, choice.after, item.askedAt) : foldedByMessage(item, messages)) continue;
    if (!choice) first ??= item.id;
    else {
      open.add(item.id);
      byHand = true;
    }
  }
  if (first && !byHand) open.add(first);
  return open;
}

/** Her press on a card's caret or line: what she sees of the others stays
 *  as it is, so no card opens because another was folded. */
export function withFoldPressed(id: string, items: readonly ChatAwaitingItem[], messages: readonly ChatMessage[], choices: ReadonlyMap<string, CardFoldChoice>): Map<string, CardFoldChoice> {
  const open = openAwaitingIds(items, messages, choices);
  const after = messages.at(-1)?.id;
  const opened: CardFoldChoice = { open: true, ...(after ? { after } : {}) };
  const next = new Map(choices);
  for (const item of items) {
    if (item.kind === "alert") continue;
    if (item.id === id) next.set(id, open.has(id) ? { open: false } : opened);
    else if (open.has(item.id)) next.set(item.id, opened);
    else if (open.has(id)) next.set(item.id, { open: false });
  }
  return next;
}
