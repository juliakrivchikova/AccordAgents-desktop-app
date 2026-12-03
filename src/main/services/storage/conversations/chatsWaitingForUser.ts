import type { ChatMessage, ChatMessageMetadata, Conversation } from "../../../../shared/types";
import { chatWorkWaitsForUser } from "../../../../shared/chatWaitsForUser";
import { PARTICIPANT_COMPACTIONS_KEY } from "../../../../shared/chatRunState";
import { pendingReplyRowHintSql } from "../constants";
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
 * waiting), their run fields and the start of their text, and for a reply
 * in progress the first one of its member finished after it. Never a chat's
 * history.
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
  const seen = new Set<string>();
  const place = (conversationId: string, sequence: number, message: ChatMessage): void => {
    const key = `${conversationId}\u0000${message.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    placed.push({ conversationId, sequence, message });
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
