import type { ChatMessage, ChatMessageMetadata, ChatPendingChoice, ChatPendingMention } from "../../shared/types";

/**
 * A chat message as it stood at a past moment (a member's read or search
 * with `before`, a past moment replayed). Only what existed then is given,
 * and every case the stored message cannot tell is left out (@main for the
 * User, 2026-12-20):
 * - a message is there only once it stood complete before the moment: a
 *   member's reply still being written then (its turn ended at or after it,
 *   or nothing says when it ended) is not, nor one edited since;
 * - a card answered, cancelled or expired at or after the moment is open;
 * - reactions given at or after it are not there;
 * - a request's statuses and the ids of its answers carry no time: not given.
 */

/** Its fields that stay as they were once the message stood complete:
 *  everything else it holds now (where its turns ran, how its cards and
 *  approvals went) is not given with `before`. */
const SETTLED_FIELDS = [
  "threadId", "parentMessageId", "chatThreadRootId", "mentions", "skillMentions", "repoFileMentions", "imageAttachments",
  "fileAttachments", "hiddenFromTimeline", "sourceMessageId", "requesterParticipantId", "runId", "turnSegmentId",
  "participantRequestDepth", "participantRequestBatchId", "participantRequestChainRootId", "combinedRequestMessageIds",
  "nativeCommand", "workedMs", "sessionCut", "importNotice", "turnStartedAt", "turnBeganAt", "takenAt", "appMessageSource", "scriptId",
  "scriptName", "artifactEventId", "accordLaunchMessageId", "interimPosts", "processingTranscript", "fileChanges", "openedSites", "activityEvents", "terminalReason",
  "editedAt", "compaction", "memberStop", "accordResolution", "askedParticipantIds", "continuesRunIds", "taskNotice", "crossChat", "paperNotice",
  "accordLaunch", "accordLaunchByMainSession", "providerSwitch", "scriptFollowUpOf", "comments"
] as const satisfies ReadonlyArray<keyof ChatMessageMetadata>;
const REQUEST_FIELDS = ["id", "requesterParticipantId", "requesterHandle", "source", "resumeRequester", "depth", "requesterDepth", "chainRootId", "createdAt", "triggerMessageId",
  "requesterTurnSegmentId", "requesterRunId", "servesRequestId", "delegation"] as const;
const REQUEST_ITEM_FIELDS = ["targetParticipantId", "targetHandle", "targetKind", "prompt", "title", "reason", "taskId", "taskPart", "deliver", "createdAt"] as const;
const CHOICE_CLOSED_AT = ["selectedAt", "cancelledAt", "expiredAt", "memberGoneAt", "archivedAt"] as const;

/** Whether the message stood complete, as it is stored now, strictly before
 *  `before` (an ISO moment). Read by the same rule as messageSettledBeforeSql. */
export function messageSettledBefore(message: Pick<ChatMessage, "role" | "createdAt" | "status" | "metadata">, before: string): boolean {
  const bound = Date.parse(before);
  const created = Date.parse(message.createdAt);
  if (!Number.isFinite(bound) || !(created < bound) || message.status === "pending") return false;
  const metadata = message.metadata as Record<string, unknown> | undefined;
  if (metadata?.editedAt !== undefined && !earlier(metadata.editedAt, bound)) return false;
  const worked = metadata?.workedMs;
  if (worked !== undefined) {
    if (typeof worked !== "number" || !Number.isFinite(worked) || worked < 0) return false;
    const start = Date.parse(typeof metadata?.turnStartedAt === "string" ? metadata.turnStartedAt : message.createdAt);
    return start + worked < bound;
  }
  // A member's turn reply whose end was not recorded (one that failed, or
  // went on in the next reply before such parts recorded theirs): when it got
  // its words is unknown.
  return !(message.role === "participant" && metadata?.runId !== undefined && metadata.appMessageSource === undefined);
}

/** messageSettledBefore as an SQL condition on a stored message's row
 *  (`created_at`, `payload_json`, of the table aliased `alias`). A row whose
 *  payload is not JSON is not one, and stops nothing (SQLite stops a whole
 *  statement on malformed JSON: `case` reads it only once it is valid). */
export function messageSettledBeforeSql(alias: string, before: string): string {
  const bound = Date.parse(before);
  if (!Number.isFinite(bound)) return "0";
  const column = (name: string): string => alias ? `${alias}.${name}` : name;
  const field = (path: string): string => `json_extract(${column("payload_json")}, '$.${path}')`;
  const type = (path: string): string => `json_type(${column("payload_json")}, '$.${path}')`;
  // Whole milliseconds since 1970, as Date.parse reads them (null when unreadable).
  const ms = (value: string): string => `cast(round((julianday(${value}) - 2440587.5) * 86400000.0) as integer)`;
  const start = `case when ${type("metadata.turnStartedAt")} = 'text' then ${field("metadata.turnStartedAt")} else ${column("created_at")} end`;
  return `(case when not json_valid(${column("payload_json")}) then 0 else
    coalesce(${ms(column("created_at"))} < ${bound}, 0)
    and coalesce(${field("status")}, '') <> 'pending'
    and (${type("metadata.editedAt")} is null or coalesce(${type("metadata.editedAt")} = 'text' and ${ms(field("metadata.editedAt"))} < ${bound}, 0))
    and case
      when ${type("metadata.workedMs")} in ('integer', 'real') then coalesce(${field("metadata.workedMs")} >= 0 and ${ms(start)} + ${field("metadata.workedMs")} < ${bound}, 0)
      when ${type("metadata.workedMs")} is not null then 0
      when ${field("role")} = 'participant' and ${type("metadata.runId")} is not null and ${type("metadata.appMessageSource")} is null then 0
      else 1
    end
  end)`;
}

/** The message as it stood at `before`: what it holds since (its card's
 *  answer, later reactions, how its request went, where its turns ran) taken
 *  out. Give it only a message messageSettledBefore keeps. */
export function messageAtMoment(message: ChatMessage, before: string): ChatMessage {
  const bound = Date.parse(before);
  const source = message.metadata;
  if (!source) return message;
  const metadata: Record<string, unknown> = {};
  for (const name of SETTLED_FIELDS) if (source[name] !== undefined) metadata[name] = source[name];
  const reactions = Object.entries(source.reactions ?? {}).flatMap(([emoji, reactors]) => {
    const then = Array.isArray(reactors) ? reactors.filter((reactor) => earlier(reactor?.at, bound)) : [];
    return then.length ? [[emoji, then] as const] : [];
  });
  if (reactions.length) metadata.reactions = Object.fromEntries(reactions);
  const choice = source.pendingChoice && choiceAtMoment(source.pendingChoice, bound);
  if (choice) metadata.pendingChoice = choice;
  if (source.pendingMentions) metadata.pendingMentions = source.pendingMentions.map((mention) => mentionAtMoment(mention, bound));
  if (source.participantRequest) {
    const request = picked(source.participantRequest, REQUEST_FIELDS);
    request.items = (source.participantRequest.items ?? []).map((item) => picked(item, REQUEST_ITEM_FIELDS));
    metadata.participantRequest = request;
  }
  return { ...message, metadata: metadata as ChatMessageMetadata };
}

/** The card as it stood: open unless it was closed before the moment (every
 *  time it was closed at known, and earlier); none when it was asked after. */
function choiceAtMoment(choice: ChatPendingChoice, bound: number): ChatPendingChoice | undefined {
  if (choice.askedAt !== undefined && !earlier(choice.askedAt, bound)) return undefined;
  const closedAt = CHOICE_CLOSED_AT.flatMap((name) => choice[name] !== undefined ? [choice[name]] : []);
  const closedBefore = choice.status !== "pending" && closedAt.length > 0 && closedAt.every((at) => earlier(at, bound));
  const { id, title, question, options, recommendedOptionId, askedAt } = choice;
  if (!closedBefore) return { id, title, question, options, status: "pending", ...(recommendedOptionId ? { recommendedOptionId } : {}), ...(askedAt ? { askedAt } : {}) };
  // Its answer stands; what came of it (the reply it started) is later.
  const { decisionEventId: _event, responseMessageId: _response, responseRunId: _run, refusals: _refusals, ...closed } = choice;
  return closed;
}

function mentionAtMoment(mention: ChatPendingMention, bound: number): ChatPendingMention {
  const decidedAt = mention.status === "approved" ? mention.approvedAt : mention.status === "rejected" ? mention.rejectedAt : undefined;
  if (decidedAt !== undefined && earlier(decidedAt, bound)) return mention;
  return { targetParticipantId: mention.targetParticipantId, targetHandle: mention.targetHandle, status: "pending" };
}

/** A stored time strictly before the bound; anything else is not. */
function earlier(at: unknown, bound: number): boolean {
  return typeof at === "string" && Date.parse(at) < bound;
}

function picked<T extends object>(value: T, names: readonly string[]): Record<string, unknown> {
  const record = value as Record<string, unknown>;
  return Object.fromEntries(names.flatMap((name) => record[name] !== undefined ? [[name, record[name]]] : []));
}
