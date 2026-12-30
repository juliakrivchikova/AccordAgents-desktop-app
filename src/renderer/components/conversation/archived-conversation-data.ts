import { t, tMessage } from "@/renderer/lib/i18n";
import type { ChatMessage, Conversation, FindingSeverity, PlanDecisionOption } from "../../../shared/types";
import { metadataString } from "../../app/conversation-helpers";
import { isHiddenImplementationPlanInternalMessage } from "./archived-message-display";

// What the old review and implementation-plan modes stored, read for the
// archived view only. Their records stay as they were saved, so any field may
// be missing, partly filled or of another type in an older one: everything is
// read through the checks at the bottom, and the cards get only strings.

export interface ArchivedResult {
  label: string;
  content: string;
  /** Who wrote it and when, from the stored message it repeats. */
  author?: string;
  createdAt?: string;
}

/** One stored text with who wrote it and when. */
export interface ArchivedNote {
  key: string;
  author?: string;
  meta?: string;
  createdAt?: string;
  content: string;
}

export interface ArchivedDecision {
  id: string;
  title: string;
  question: string;
  impact: string;
  options: PlanDecisionOption[];
  recommendedOptionId?: string;
  selectedOptionId?: string;
  author: string;
  createdAt?: string;
  /** An answer was saved, or the User closed its thread. */
  answered: boolean;
  /** The saved answer, then the decision's thread in time order. */
  notes: ArchivedNote[];
}

export interface ArchivedFinding {
  id: string;
  title: string;
  author?: string;
  createdAt?: string;
  severity?: FindingSeverity;
  statusLabel: string;
  content: string;
  /** The members' original items, the debate rounds, then the User's review. */
  notes: ArchivedNote[];
}

type StoredDecision = Omit<ArchivedDecision, "selectedOptionId" | "answered" | "notes">;

interface StoredAnswer {
  decisionId: string;
  answer: string;
  selectedOptionId?: string;
  automatic: boolean;
}

interface StoredReply extends ArchivedNote {
  decisionId: string;
}

interface StoredReview {
  findingId: string;
  note: ArchivedNote;
}

const STORED_ROLES = new Set<ChatMessage["role"]>(["user", "participant", "system", "summary", "script"]);
const SEVERITIES: readonly FindingSeverity[] = ["Critical", "High", "Medium", "Low", "Info"];
const DISPUTED_STANCES = new Set(["rejected", "originator-rebuttal", "final-resolution"]);

export function archivedResults(conversation: Conversation): ArchivedResult[] {
  const results: ArchivedResult[] = [];
  const finalPlan = metadataString(metadataOf(conversation).implementationPlanFinalMarkdown);
  if (finalPlan) results.push({ label: t("Final plan"), content: finalPlan });
  const summary = metadataString(conversation.finalSummary);
  if (summary && summary !== finalPlan) results.push({ label: t("Summary"), content: summary });
  return results.map((result) => ({ ...result, ...resultByline(conversation, result.content) }));
}

/** The author and time of the stored summary message a result repeats: that
 *  message is not shown again, so its byline goes with the result. */
function resultByline(conversation: Conversation, content: string): Pick<ArchivedResult, "author" | "createdAt"> {
  const source = list(conversation.messages).find((item) =>
    isRecord(item) && item.role === "summary" && text(item.content)?.trim() === content.trim());
  if (!isRecord(source)) return {};
  return { author: text(source.participantLabel), createdAt: text(source.createdAt) };
}

/** The stored messages the old modes showed: no progress lines, no planner
 *  internals, and no summary message repeating a result shown above. */
export function archivedMessages(conversation: Conversation, results: ArchivedResult[]): ChatMessage[] {
  const resultTexts = new Set(results.map((result) => result.content));
  return list(conversation.messages).flatMap((item, index) => {
    const message = storedMessage(item, index);
    const shown = message &&
      !message.progressPhase &&
      !isHiddenImplementationPlanInternalMessage(message, conversation.kind) &&
      !(message.role === "summary" && resultTexts.has(message.content.trim()));
    return shown ? [message] : [];
  });
}

export function archivedDecisions(conversation: Conversation): ArchivedDecision[] {
  const metadata = metadataOf(conversation);
  const answers = list(metadata.implementationPlanAnswers).flatMap(storedAnswer);
  const replies = list(metadata.planDecisionReplies).flatMap(storedReply).sort(byCreatedAt);
  const selections = textRecord(metadata.pendingDecisionSelections);
  const resolutions = record(metadata.pendingDecisionResolutions);
  const byId = new Map<string, StoredDecision>();
  for (const item of [...list(metadata.planDecisionRequests), ...list(metadata.pendingDecisions)]) {
    const decision = storedDecision(item);
    if (decision) byId.set(decision.id, decision);
  }
  answers.forEach((answer, index) => {
    if (!byId.has(answer.decisionId)) byId.set(answer.decisionId, decisionFromAnswer(answer, text(conversation.updatedAt), index));
  });
  for (const reply of replies) {
    if (!byId.has(reply.decisionId)) byId.set(reply.decisionId, decisionFromReply(reply));
  }
  return [...byId.values()].sort(byCreatedAt).map((decision) => {
    const answer = answers.filter((item) => item.decisionId === decision.id).pop();
    return {
      ...decision,
      selectedOptionId: answer?.selectedOptionId ?? selections[decision.id],
      answered: Boolean(answer) || resolutions[decision.id] === true,
      notes: [
        ...(answer ? [answerNote(answer)] : []),
        ...replies.filter((reply) => reply.decisionId === decision.id)
      ]
    };
  });
}

export function archivedFindings(conversation: Conversation): { findings: ArchivedFinding[]; unmatchedReviews: ArchivedNote[] } {
  const reviews = list(metadataOf(conversation).planItemReviews).flatMap(storedReview);
  const findings = list(conversation.findings).flatMap((item) => storedFinding(item, reviews));
  const findingIds = new Set(findings.map((finding) => finding.id));
  return {
    findings,
    unmatchedReviews: reviews.filter((review) => !findingIds.has(review.findingId)).map((review) => review.note)
  };
}

export function formatArchivedTime(value: unknown): string | undefined {
  const stored = text(value);
  if (!stored) return undefined;
  const date = new Date(stored);
  return Number.isNaN(date.getTime()) ? stored : date.toLocaleString();
}

function storedMessage(item: unknown, index: number): ChatMessage | undefined {
  if (!isRecord(item)) return undefined;
  const content = text(item.content);
  if (!content?.trim()) return undefined;
  return {
    ...(item as unknown as ChatMessage),
    id: text(item.id) || `message-${index}`,
    role: STORED_ROLES.has(item.role as ChatMessage["role"]) ? item.role as ChatMessage["role"] : "system",
    content,
    participantId: text(item.participantId),
    participantLabel: text(item.participantLabel),
    createdAt: text(item.createdAt) ?? "",
    metadata: isRecord(item.metadata) ? item.metadata as ChatMessage["metadata"] : undefined
  };
}

function storedDecision(item: unknown): StoredDecision | undefined {
  if (!isRecord(item)) return undefined;
  const id = text(item.id);
  const title = text(item.title)?.trim() ?? "";
  const question = text(item.question)?.trim() ?? "";
  if (!id?.trim() || (!title && !question)) return undefined;
  const labels = texts(item.sourceParticipantLabels);
  return {
    id,
    title: title || t("Decision"),
    question,
    impact: text(item.impact)?.trim() ?? "",
    options: list(item.options).flatMap(storedOption),
    recommendedOptionId: text(item.recommendedOptionId),
    author: labels.length ? labels.join(", ") : t("Agent"),
    createdAt: text(item.createdAt)
  };
}

function storedOption(item: unknown): PlanDecisionOption[] {
  if (!isRecord(item)) return [];
  const id = text(item.id);
  const label = text(item.label);
  return id && label ? [{ id, label, description: text(item.description)?.trim() || undefined }] : [];
}

function storedAnswer(item: unknown): StoredAnswer[] {
  if (!isRecord(item)) return [];
  const decisionId = text(item.decisionId);
  const answer = text(item.answer)?.trim();
  if (!decisionId?.trim() || !answer) return [];
  return [{ decisionId, answer, selectedOptionId: text(item.selectedOptionId), automatic: item.answerSource === "automatic" }];
}

function storedReply(item: unknown, index: number): StoredReply[] {
  if (!isRecord(item)) return [];
  const decisionId = text(item.decisionId);
  const content = text(item.content);
  if (!decisionId?.trim() || !content?.trim()) return [];
  const fromUser = item.role === "user";
  return [{
    decisionId,
    key: text(item.id) || `reply-${index}`,
    author: fromUser ? t("You") : text(item.participantLabel) ?? t("Member"),
    meta: t(item.status === "error" ? "Reply error" : item.answerSource === "automatic" ? "Automatic" : fromUser ? "Message" : "Reply"),
    createdAt: text(item.createdAt),
    content
  }];
}

function storedReview(item: unknown, index: number): StoredReview[] {
  if (!isRecord(item)) return [];
  const findingId = text(item.findingId);
  if (!findingId || (item.status !== "confirmed" && item.status !== "commented")) return [];
  const commented = item.status === "commented";
  return [{
    findingId,
    note: {
      key: `review-${findingId}-${index}`,
      author: t("You"),
      meta: t(commented ? "Item comment" : "Item confirmation"),
      createdAt: text(item.updatedAt) ?? text(item.createdAt),
      content: commented ? text(item.comment) ?? "" : t("Confirmed as-is.")
    }
  }];
}

function storedFinding(item: unknown, reviews: StoredReview[]): ArchivedFinding[] {
  if (!isRecord(item)) return [];
  const id = text(item.id);
  const title = text(item.title);
  if (id === undefined || title === undefined) return [];
  const rounds = list(item.rounds).flatMap(storedRound).sort((left, right) => byCreatedAt(left.note, right.note));
  const sourceItems = list(item.sourceItems).flatMap(storedSourceItem);
  const labels = texts(item.sourceParticipantLabels);
  const review = reviews.filter((candidate) => candidate.findingId === id).pop();
  return [{
    id,
    title,
    author: labels.length ? labels.join(", ") : text(item.sourceParticipantLabel),
    createdAt: text(item.createdAt),
    severity: SEVERITIES.find((severity) => severity === item.severity),
    statusLabel: findingStatusLabel(item.status, rounds.map((round) => round.stance)),
    content: findingContent(item, sourceItems.length > 0),
    notes: [...sourceItems, ...rounds.map((round) => round.note), ...(review ? [review.note] : [])]
  }];
}

function storedRound(item: unknown, index: number): { stance?: string; note: ArchivedNote }[] {
  if (!isRecord(item)) return [];
  const content = text(item.content);
  if (!content?.trim()) return [];
  const stance = text(item.stance);
  return [{
    stance,
    note: {
      key: text(item.id) || `round-${index}`,
      author: text(item.participantLabel),
      meta: stance ? stanceLabel(stance) : undefined,
      createdAt: text(item.createdAt),
      content
    }
  }];
}

function storedSourceItem(item: unknown, index: number): ArchivedNote[] {
  if (!isRecord(item)) return [];
  const raw = text(item.rawContent)?.trim();
  const content = raw || [
    labelled(t("Title:"), item.title),
    labelled(t("Claim:"), item.claim),
    labelled(t("Evidence:"), item.evidence),
    labelled(t("Recommended action:"), item.action)
  ].filter(Boolean).join("\n\n");
  return content ? [{ key: `source-${index}`, author: text(item.participantLabel), meta: t("Original plan"), content }] : [];
}

/** An answer whose decision was not saved: its text says what it answered. */
function decisionFromAnswer(answer: StoredAnswer, createdAt: string | undefined, index: number): StoredDecision {
  const title = answer.answer.match(/^Decision:\s*(.+)$/m)?.[1]?.trim();
  const question = answer.answer.match(/^Question:\s*(.+)$/m)?.[1]?.trim();
  const selectedLabel = answer.answer.match(/^Selected option:\s*(.+)$/m)?.[1]?.trim();
  const optionId = answer.selectedOptionId?.trim();
  const optionLabel = selectedLabel || optionId;
  const firstContentLine = answer.answer
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !/^(Decision|Question|Selected option|Thread transcript|Automatic answer|Reason):/i.test(line));
  return {
    id: answer.decisionId,
    title: title || t("Decision answer {index}", { index: index + 1 }),
    question: question || firstContentLine || t("Saved decision answer"),
    impact: "",
    options: optionLabel ? [{ id: optionId || "answered", label: optionLabel }] : [],
    author: t("Agent"),
    createdAt
  };
}

function decisionFromReply(reply: StoredReply): StoredDecision {
  return { id: reply.decisionId, title: t("Decision thread"), question: "", impact: "", options: [], author: t("Agent"), createdAt: reply.createdAt };
}

function answerNote(answer: StoredAnswer): ArchivedNote {
  return {
    key: "answer",
    author: t(answer.automatic ? "Planner" : "You"),
    meta: t(answer.automatic ? "Automatic answer" : "Answer"),
    content: answer.answer
  };
}

function findingStatusLabel(status: unknown, stances: (string | undefined)[]): string {
  if (status === "Confirmed") return t("confirmed");
  if (status === "Rejected") return t("filtered out");
  return t(stances.some((stance) => stance !== undefined && DISPUTED_STANCES.has(stance)) ? "disputed" : "unresolved");
}

function findingContent(finding: Record<string, unknown>, hasSourceItems: boolean): string {
  const claim = text(finding.claim) || text(finding.description) || "";
  return (hasSourceItems
    ? [claim && `${t("**Decision:**")} ${claim}`, labelled(t("**Context:**"), finding.evidence), labelled(t("**Next steps:**"), finding.action)]
    : [labelled(t("Claim:"), finding.claim) || claim, labelled(t("Evidence:"), finding.evidence), labelled(t("Recommended action:"), finding.action)]
  ).filter(Boolean).join("\n\n");
}

function stanceLabel(stance: string): string {
  return tMessage(stance.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" "));
}

function labelled(prefix: string, value: unknown): string {
  const stored = text(value);
  return stored ? `${prefix} ${stored}` : "";
}

function byCreatedAt(left: { createdAt?: string }, right: { createdAt?: string }): number {
  return timeOf(left.createdAt) - timeOf(right.createdAt);
}

function timeOf(value: string | undefined): number {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : 0;
}

function metadataOf(conversation: Conversation): Record<string, unknown> {
  return record(conversation.metadata);
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function texts(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function textRecord(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}
