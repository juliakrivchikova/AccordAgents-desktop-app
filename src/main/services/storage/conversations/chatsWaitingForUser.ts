import type { ChatMessage, ChatMessageMetadata, Conversation } from "../../../../shared/types";
import { chatWorkWaitsForUser } from "../../../../shared/chatWaitsForUser";
import { PARTICIPANT_COMPACTIONS_KEY } from "../../../../shared/chatRunState";
import { inlineRequestRowHintSql, pendingReplyRowHintSql } from "../constants";
import { parseHexText, sqlString, sqlStringList } from "../database/sqlText";
import type { StorageModules } from "../modules";

/** At most this many chats at work are read for it per list: more is a store
 *  full of replies that never ended, and those show as working, as before. */
const MAX_CHATS_READ = 50;

/** Long enough for every hidden "waiting for approval" status of a member's
 *  reply (isParticipantRequestWaitingStatus), which are one sentence. */
const CONTENT_CHARS = 400;

/** The run bookkeeping the rule reads (chatActiveRuns.ts), by metadata key. */
const RUN_STATE_KEYS = [
  "activeRunIds",
  "runId",
  "activeRunOwnersByRunId",
  "activeRunParticipantIdsByRunId",
  "remoteRunHandles",
  PARTICIPANT_COMPACTIONS_KEY
] as const;

/** What a member's message carries that the rule reads, by metadata key. */
const MESSAGE_METADATA_KEYS = [
  "runId",
  "queuedBehind",
  "turnQueued",
  "turnStartedAt",
  "turnBeganAt",
  "remoteRunStatus",
  "hiddenFromTimeline",
  "pendingChoice",
  "serverCard",
  "pendingMentions"
] as const;

/** Of those, the ones that hold true or false: json_extract reads them as 1
 *  or 0, which the rule (`=== true`) would not take for true. */
const BOOLEAN_METADATA_KEYS: ReadonlySet<string> = new Set(["hiddenFromTimeline", "turnQueued"]);

/**
 * The chats among these, all at work, whose work is all held up by the
 * User's cards (chatWorkWaitsForUser), so the chat list can show them waiting
 * for her as an open chat does. Reads only what the rule needs: each chat's
 * run bookkeeping, member ids and waiting approvals, and of its messages the
 * few rows with something pending (a reply in progress, a choice or a mention
 * waiting), their run fields and the start of their text, for a reply
 * in progress the first one of its member finished after it, and for a live
 * run's reply the requests its member asked after it to be answered within
 * its call (membersWaitingInCall). Never a chat's history.
 */
export async function chatsWorkWaitingForUser(
  storage: Pick<StorageModules, "sqlite">,
  conversationIds: readonly string[]
): Promise<Set<string>> {
  const ids = [...new Set(conversationIds.filter((id) => typeof id === "string" && id.trim()))].slice(0, MAX_CHATS_READ);
  const waiting = new Set<string>();
  if (ids.length === 0) return waiting;
  const body = `coalesce(nullif(body_json, ''), payload_json)`;
  const states = await storage.sqlite.queryJson<{ id: string; stateJson: string | null }>(
    `
      select id, json_object(
        ${RUN_STATE_KEYS.map((key) => `${sqlString(key)}, json_extract(${body}, ${sqlString(`$.metadata.${key}`)})`).join(",\n        ")},
        'participants', (
          select json_group_array(json_object('id', json_extract(participant.value, '$.id')))
          from json_each(${body}, '$.metadata.participants') as participant
        ),
        'pendingAppToolApprovals', (
          select json_group_array(json_object(
            'status', 'pending',
            'requesterParticipantId', json_extract(approval.value, '$.requesterParticipantId'),
            'toolName', json_extract(approval.value, '$.toolName'),
            'resumeContext', json_object('runId', json_extract(approval.value, '$.resumeContext.runId')),
            'request', json_object('kind', json_extract(approval.value, '$.request.kind'), 'blocksTask', json_extract(approval.value, '$.request.blocksTask'), 'userQuestion', json_extract(approval.value, '$.request.userQuestion')),
            'createdAt', json_extract(approval.value, '$.createdAt')
          ))
          from json_each(${body}, '$.metadata.pendingAppToolApprovals') as approval
          where json_extract(approval.value, '$.status') = 'pending'
        )
      ) as stateJson
      from conversations
      where id in ${sqlStringList(ids)} and kind = 'chat' and json_valid(${body});
    `
  );
  if (states.length === 0) return waiting;
  const rows = await storage.sqlite.queryJson<{
    conversationId: string;
    id: string;
    sequence: number;
    status: string | null;
    participantId: string | null;
    createdAt: string | null;
    metadataJson: string | null;
    contentHex: string | null;
    finishedLaterJson: string | null;
  }>(
    `
      select
        conversation_id as conversationId,
        message_id as id,
        sequence,
        json_extract(payload_json, '$.status') as status,
        json_extract(payload_json, '$.participantId') as participantId,
        json_extract(payload_json, '$.createdAt') as createdAt,
        json_object(${MESSAGE_METADATA_KEYS.map((key) => `${sqlString(key)}, json_extract(payload_json, ${sqlString(`$.metadata.${key}`)})`).join(", ")}) as metadataJson,
        hex(substr(json_extract(payload_json, '$.content'), 1, ${CONTENT_CHARS})) as contentHex,
        ${finishedLaterSql()} as finishedLaterJson
      from conversation_messages
      where conversation_id in ${sqlStringList(states.map((state) => state.id))}
        and ${pendingReplyRowHintSql("payload_json")}
        and json_valid(payload_json)
        and json_extract(payload_json, '$.role') = 'participant';
    `
  );
  const placed: Array<{ conversationId: string; sequence: number; message: ChatMessage }> = [];
  const seen = new Map<string, { conversationId: string; sequence: number; message: ChatMessage }>();
  const place = (conversationId: string, sequence: number, message: ChatMessage): void => {
    const key = `${conversationId}\u0000${message.id}`;
    const held = seen.get(key);
    // A row read twice (a request that is also a pending row): its request
    // joins what was read of it first.
    if (held) {
      const request = message.metadata?.participantRequest;
      if (request && !held.message.metadata?.participantRequest) held.message = { ...held.message, metadata: { ...held.message.metadata, participantRequest: request } };
      return;
    }
    const entry = { conversationId, sequence, message };
    seen.set(key, entry);
    placed.push(entry);
  };
  for (const row of rows) {
    if (typeof row.id !== "string" || !row.id) continue;
    place(row.conversationId, row.sequence, {
      id: row.id,
      role: "participant",
      status: (typeof row.status === "string" ? row.status : "done") as ChatMessage["status"],
      ...(typeof row.participantId === "string" ? { participantId: row.participantId } : {}),
      content: contentOf(row.contentHex),
      createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
      metadata: messageMetadataOf(row.metadataJson)
    });
    const later = parsedObject(row.finishedLaterJson);
    if (typeof later.id === "string" && typeof later.sequence === "number" && typeof later.runId === "string" && typeof row.participantId === "string") {
      place(row.conversationId, later.sequence, {
        id: later.id, role: "participant", participantId: row.participantId, status: "done", content: "",
        createdAt: typeof later.createdAt === "string" ? later.createdAt : "", metadata: { runId: later.runId }
      });
    }
  }
  for (const request of await requestsAskedInCall(storage, states, placed)) place(request.conversationId, request.sequence, request.message);
  // In the chat's order, sorted here: an order by in the query makes SQLite
  // walk every message of the chat instead of the partial index.
  placed.sort((left, right) => left.sequence - right.sequence);
  const messagesByChat = new Map<string, ChatMessage[]>();
  for (const { conversationId, message } of placed) {
    messagesByChat.set(conversationId, [...(messagesByChat.get(conversationId) ?? []), message]);
  }
  for (const state of states) {
    const metadata = withoutNulls(parsedObject(state.stateJson)) as Conversation["metadata"];
    if (chatWorkWaitsForUser({ metadata, messages: messagesByChat.get(state.id) ?? [] })) waiting.add(state.id);
  }
  return waiting;
}

/** For a member's reply still marked in progress, the first reply of that
 *  member finished after it in another run: with it the rule knows the
 *  reply is over (a copy that missed its end), as it does reading the whole
 *  chat. Walks the chat forward from the reply through its sequence index
 *  and stops at the first; a reply in progress is near the chat's end. */
function finishedLaterSql(): string {
  const runId = (table: string): string => `json_extract(${table}.payload_json, '$.metadata.runId')`;
  return `case when json_extract(conversation_messages.payload_json, '$.status') = 'pending' and trim(coalesce(${runId("conversation_messages")}, '')) <> '' then (
          select json_object('id', later.message_id, 'sequence', later.sequence, 'runId', ${runId("later")},
            'createdAt', json_extract(later.payload_json, '$.createdAt'))
          from conversation_messages as later
          where later.conversation_id = conversation_messages.conversation_id
            and later.sequence > conversation_messages.sequence
            and json_valid(later.payload_json)
            and json_extract(later.payload_json, '$.role') = 'participant'
            and json_extract(later.payload_json, '$.participantId') = json_extract(conversation_messages.payload_json, '$.participantId')
            and json_extract(later.payload_json, '$.status') = 'done'
            and trim(coalesce(${runId("later")}, '')) <> ''
            and ${runId("later")} <> ${runId("conversation_messages")}
          order by later.sequence
          limit 1
        ) end`;
}

/** The requests asked to be answered within their requester's call
 *  (resumeRequester false) after each chat's earliest reply in progress,
 *  with what the rule reads of them (membersWaitingInCall). */
async function requestsAskedInCall(
  storage: Pick<StorageModules, "sqlite">,
  states: ReadonlyArray<{ id: string }>,
  placed: ReadonlyArray<{ conversationId: string; sequence: number; message: ChatMessage }>
): Promise<Array<{ conversationId: string; sequence: number; message: ChatMessage }>> {
  const chats = new Set(states.map((state) => state.id));
  const from = new Map<string, number>();
  for (const { conversationId, sequence, message } of placed) {
    if (!chats.has(conversationId) || message.status !== "pending") continue;
    from.set(conversationId, Math.min(from.get(conversationId) ?? sequence, sequence));
  }
  return readRequestsAskedInCall(storage, from);
}

/** A chat's requests asked to be answered within their requester's call
 *  from the earliest of these messages on (its members' turns in progress),
 *  as the rule reads them (membersWaitingInCall): the phone's list holds a
 *  member waiting in its call as the desktop's does. */
export async function chatRequestsAskedInCallSince(
  storage: Pick<StorageModules, "sqlite">,
  conversationId: string,
  messageIds: readonly string[]
): Promise<ChatMessage[]> {
  const ids = [...new Set(messageIds.filter((id) => typeof id === "string" && id))].slice(0, 200);
  if (ids.length === 0) return [];
  const [first] = await storage.sqlite.queryJson<{ sequence: number | null }>(
    `select min(sequence) as sequence from conversation_messages
      where conversation_id = ${sqlString(conversationId)} and message_id in ${sqlStringList(ids)};`
  );
  if (typeof first?.sequence !== "number") return [];
  const found = await readRequestsAskedInCall(storage, new Map([[conversationId, first.sequence]]));
  return found.map((request) => request.message);
}

/** The requests asked to be answered within their requester's call from
 *  a sequence of each chat on, read through the
 *  partial index of such rows (idx_conversation_messages_inline_request). */
async function readRequestsAskedInCall(
  storage: Pick<StorageModules, "sqlite">,
  from: ReadonlyMap<string, number>
): Promise<Array<{ conversationId: string; sequence: number; message: ChatMessage }>> {
  if (from.size === 0) return [];
  const batch = (path: string): string => `json_extract(payload_json, ${sqlString(`$.metadata.participantRequest.${path}`)})`;
  const rows = await storage.sqlite.queryJson<{ conversationId: string; id: string; sequence: number; requestJson: string | null; itemsJson: string | null }>(
    `
      select conversation_id as conversationId, message_id as id, sequence,
        json_object('requesterParticipantId', ${batch("requesterParticipantId")}, 'requesterRunId', ${batch("requesterRunId")},
          'resumeRequester', ${batch("resumeRequester")}, 'completedInToolCall', ${batch("completedInToolCall")},
          'inlineWaitEndedAt', ${batch("inlineWaitEndedAt")},
          'requesterResumeEnded', json_type(payload_json, '$.metadata.participantRequest.requesterResumeEnded')) as requestJson,
        (select json_group_array(json_object('targetParticipantId', json_extract(item.value, '$.targetParticipantId'), 'status', json_extract(item.value, '$.status')))
          from json_each(payload_json, '$.metadata.participantRequest.items') as item) as itemsJson
      from conversation_messages
      where (${[...from].map(([conversationId, sequence]) =>
        `(conversation_id = ${sqlString(conversationId)} and sequence >= ${Math.trunc(sequence)} and ${inlineRequestRowHintSql("payload_json")})`).join(" or ")})
        and json_valid(payload_json);
    `
  );
  return rows.flatMap((row) => {
    const request = withoutNulls(parsedObject(row.requestJson));
    if (typeof row.id !== "string" || (request.resumeRequester !== 0 && request.resumeRequester !== false)) return [];
    const items = parsedArray(row.itemsJson);
    const participantRequest = {
      ...request,
      resumeRequester: false,
      completedInToolCall: request.completedInToolCall === 1 || request.completedInToolCall === true,
      // Ended in whatever shape it was written: the rule reads only that it is there.
      ...(request.requesterResumeEnded && request.requesterResumeEnded !== "null" ? { requesterResumeEnded: { reason: "stopped", at: "" } } : {}),
      items
    };
    return [{
      conversationId: row.conversationId,
      sequence: row.sequence,
      message: { id: row.id, role: "participant", status: "done", content: "", createdAt: "", metadata: { participantRequest } as unknown as ChatMessageMetadata }
    }];
  });
}

function parsedArray(json: string | null): unknown[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function parsedObject(json: string | null): Record<string, unknown> {
  if (typeof json !== "string" || !json) return {};
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function messageMetadataOf(json: string | null): ChatMessageMetadata {
  const metadata = withoutNulls(parsedObject(json));
  for (const key of BOOLEAN_METADATA_KEYS) {
    if (key in metadata) metadata[key] = metadata[key] === true || metadata[key] === 1;
  }
  return metadata as ChatMessageMetadata;
}

/** A key the row does not hold comes back as null: it is left out. */
function withoutNulls(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null));
}

function contentOf(hex: string | null): string {
  try {
    return parseHexText(hex ?? "", "a member's message");
  } catch {
    return "";
  }
}
