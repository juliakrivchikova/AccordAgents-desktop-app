import { openRequestRowHint, pendingReplyRowHintSql } from "../constants";
import type {
  ChatForkSeenReply, ChatMessage, ChatParticipantRequestBatch, Conversation, ConversationMessagePage,
  ConversationMessagePageRequest, ConversationOpenResult
} from "../../../../shared/types";
import type { ConversationWindowRanges } from "../../../../shared/conversationUpdates";
import { sanitizeConversationWarnings } from "../../../../shared/warnings";
import { forkFromMessageMember, forkSeenReplyOf, isMemberTurnEnd } from "../../../../shared/forkToNewChat";
import type { ForkFromMessagePoint, ForkReplyView } from "../../../../shared/forkToNewChat";
import { clearLegacyAccordState, normalizeMessagePageLimit } from "./conversationBody";
import { parseHexJson, sqlString, sqlStringList } from "../database/sqlText";
import type { StorageModules } from "../modules";

// A page of older messages stops once it holds this much (its first message
// always comes): a page of 80 replies with their tool steps ran to about 1 MB,
// read, decoded and sent to the window on every scroll to older history.
export const HISTORY_PAGE_MAX_BYTES = 256 * 1024;

/** What a fork's cut reads of a reply (a reply can carry a long transcript). */
interface TurnEndRow { id: string; sequence: number; createdAt?: string; turnStartedAt?: string; workedMs?: number; sessionCut?: string; turnContinues?: number }

const TURN_END_FIELDS = `message_id as id, sequence,
              json_extract(payload_json, '$.createdAt') as createdAt,
              json_extract(payload_json, '$.metadata.turnStartedAt') as turnStartedAt,
              json_extract(payload_json, '$.metadata.workedMs') as workedMs,
              json_extract(payload_json, '$.metadata.sessionCut') as sessionCut,
              (json_type(payload_json, '$.metadata.turnContinues') = 'true') as turnContinues`;

/** Reads one conversation, or a page of its messages. */
export class ConversationReads {
  constructor(private readonly storage: Pick<StorageModules, "schema" | "sqlite">) {}

  /** A chat's kind, project folder and members, without its messages or
   *  the rest of its body (members' memory asks this on every request); its
   *  main session and view, for how the server words what it sends outside
   *  (an urgent alert names nobody by handle in the sessions view). */
  async conversationAccess(id: string): Promise<{ kind: string; repoPath?: string; participants: unknown[]; mainSessionParticipantId?: string; chatView?: string } | undefined> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<{ kind: string; repoPath: string | null; participantsJson: string | null; mainSessionParticipantId: string | null; chatView: string | null }>(
      `select kind, repo_path as repoPath,
         json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.participants') as participantsJson,
         json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.mainSessionParticipantId') as mainSessionParticipantId,
         json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.chatView') as chatView
       from conversations where id = ${sqlString(id)};`
    );
    const row = rows[0];
    if (!row) return undefined;
    let participants: unknown[] = [];
    try {
      const parsed = row.participantsJson ? JSON.parse(row.participantsJson) as unknown : [];
      if (Array.isArray(parsed)) participants = parsed;
    } catch {
      participants = [];
    }
    return {
      kind: row.kind,
      ...(row.repoPath ? { repoPath: row.repoPath } : {}),
      participants,
      ...(typeof row.mainSessionParticipantId === "string" && row.mainSessionParticipantId ? { mainSessionParticipantId: row.mainSessionParticipantId } : {}),
      ...(typeof row.chatView === "string" && row.chatView ? { chatView: row.chatView } : {})
    };
  }

  /** A chat's member requests, oldest first, each only its batch (not the
   *  rest of its message): the whole history's tasks, read once to give the
   *  members made before titles were kept with them theirs. */
  async chatRequestBatches(conversationId: string): Promise<ChatParticipantRequestBatch[]> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<{ requestHex: string | null }>(
      `select hex(json_extract(payload_json, '$.metadata.participantRequest')) as requestHex from conversation_messages
       where conversation_id = ${sqlString(conversationId)}
         and instr(payload_json, '"participantRequest"') > 0
       order by sequence asc;`
    );
    return rows.flatMap((row) => {
      if (!row.requestHex) return [];
      try {
        const batch = parseHexJson<ChatParticipantRequestBatch>(row.requestHex, `request batches ${conversationId}`);
        return batch && typeof batch === "object" && Array.isArray(batch.items) ? [batch] : [];
      } catch {
        return [];
      }
    });
  }

  /** A chat's member session records (this device's own), without its
   *  messages: a main session made by Fork to new chat reads the session of
   *  the member it copies from that member's chat, which can be thousands of
   *  messages long. `undefined` when no such chat is stored. */
  async conversationParticipantSessions(id: string): Promise<unknown[] | undefined> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<{ kind: string; sessionsJson: string | null }>(
      `select kind,
         json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.participantSessions') as sessionsJson
       from conversations where id = ${sqlString(id)};`
    );
    const row = rows[0];
    if (!row || row.kind !== "chat") return undefined;
    try {
      const parsed = row.sessionsJson ? JSON.parse(row.sessionsJson) as unknown : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** The titles of the chats named (those this device still has). */
  async conversationTitles(ids: readonly string[]): Promise<Record<string, string>> {
    if (!ids.length) return {};
    await this.storage.schema.init();
    // sqlStringList is already parenthesized: one more pair makes a row value
    // that sqlite refuses as soon as there are two ids.
    const rows = await this.storage.sqlite.queryJson<{ id: string; title: string }>(`select id, title from conversations where id in ${sqlStringList(ids)};`);
    return Object.fromEntries(rows.map((row) => [row.id, row.title]));
  }

  async getConversation(id: string): Promise<Conversation | undefined> {
    await this.storage.schema.init();
    return this.readWholeConversation(id);
  }

  /** A chat's project folder, without reading a conversation that can be
   *  thousands of messages long. `undefined` when the chat is not stored. */
  async conversationRepoPath(id: string): Promise<{ repoPath?: string } | undefined> {
    await this.storage.schema.init();
    const [row] = await this.storage.sqlite.queryJson<{ repoPath: string | null }>(
      `select repo_path as repoPath from conversations where id = ${sqlString(id)} limit 1;`
    );
    if (!row) return undefined;
    return typeof row.repoPath === "string" && row.repoPath.trim() ? { repoPath: row.repoPath } : {};
  }

  /** The project folders of the chats kept here, each as its chats name it
   *  (one row per folder; no chat is read). */
  async chatProjectPaths(): Promise<string[]> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<{ repoPath: string }>(
      "select distinct repo_path as repoPath from conversations where kind = 'chat' and coalesce(trim(repo_path), '') <> '';"
    );
    return rows.map((row) => row.repoPath).filter((repoPath): repoPath is string => typeof repoPath === "string");
  }

  /** Whether a chat is stored here (and holds one message), without reading
   *  a conversation that can be thousands of messages long. */
  async conversationPresence(id: string, messageId?: string): Promise<{ kind: Conversation["kind"]; hasMessage: boolean } | undefined> {
    await this.storage.schema.init();
    const hasMessage = messageId
      ? `exists(select 1 from conversation_messages where conversation_id = ${sqlString(id)} and message_id = ${sqlString(messageId)})`
      : "0";
    const [row] = await this.storage.sqlite.queryJson<{ kind: Conversation["kind"]; hasMessage: number }>(
      `select kind, ${hasMessage} as hasMessage from conversations where id = ${sqlString(id)} limit 1;`
    );
    return row ? { kind: row.kind, hasMessage: Boolean(row.hasMessage) } : undefined;
  }

  /** Fields needed for the one-time repairs of legacy member pointers,
   * unfinished compactions and requester resumes. Never return transcripts,
   * attachments, ordinary reply text or complete messages. */
  async openMaintenanceRows(id: string): Promise<ChatMessage[]> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryText(`
      select json_object('id', message_id, 'createdAt', created_at,
        'role', json_extract(payload_json, '$.role'), 'participantId', json_extract(payload_json, '$.participantId'),
        'content', case when instr(lower(json_extract(payload_json, '$.content')), 'user approval') > 0 then json_extract(payload_json, '$.content') else '' end,
        'metadata', json_object('hiddenFromTimeline', json(case when json_extract(payload_json, '$.metadata.hiddenFromTimeline') = 1 then 'true' else 'false' end),
          'chatThreadRootId', json_extract(payload_json, '$.metadata.chatThreadRootId'), 'runId', json_extract(payload_json, '$.metadata.runId'),
          'selfCompaction', json_extract(payload_json, '$.metadata.selfCompaction'), 'appMessageSource', json_extract(payload_json, '$.metadata.appMessageSource'),
          'participantRequest', json_extract(payload_json, '$.metadata.participantRequest')))
      from conversation_messages where conversation_id = ${sqlString(id)}
        and (json_extract(payload_json, '$.role') = 'participant' or instr(payload_json, '"participantRequest":') > 0)
      order by sequence;`);
    return rows ? rows.split("\n").map((line) => JSON.parse(line) as ChatMessage) : [];
  }

  async attachmentMetadataById(id: string, attachmentId: string): Promise<ChatMessage["metadata"] | undefined> {
    await this.storage.schema.init();
    const [row] = await this.storage.sqlite.queryJson<{ files: string | null; images: string | null }>(
      `select json_extract(m.payload_json, '$.metadata.fileAttachments') as files,
              json_extract(m.payload_json, '$.metadata.imageAttachments') as images
        from conversation_messages m join conversations c on c.id = m.conversation_id
        where m.conversation_id = ${sqlString(id)} and c.kind = 'chat'
          and instr(m.payload_json, 'Attachments"') > 0
          and not exists(select 1 from deleted_conversations where conversation_id = c.id)
          and not exists(select 1 from json_each(coalesce(nullif(c.body_json, ''), c.payload_json), '$.metadata.removedChatMessageIds')
                         where value = m.message_id)
          and (exists(select 1 from json_each(m.payload_json, '$.metadata.fileAttachments') where case when type = 'object' then json_extract(value, '$.id') end = ${sqlString(attachmentId)})
            or exists(select 1 from json_each(m.payload_json, '$.metadata.imageAttachments') where case when type = 'object' then json_extract(value, '$.id') end = ${sqlString(attachmentId)}))
        order by m.sequence limit 1;`);
    return row && { fileAttachments: JSON.parse(row.files ?? "[]"), imageAttachments: JSON.parse(row.images ?? "[]") };
  }

  /** Attachment metadata arrays of a chat's messages (newest message first),
   *  without transferring message bodies from a large conversation. */
  async conversationAttachmentMetadata(
    id: string
  ): Promise<{ kind: Conversation["kind"]; rows: Array<{ fileAttachments?: unknown; imageAttachments?: unknown }> } | undefined> {
    await this.storage.schema.init();
    const [chat] = await this.storage.sqlite.queryJson<{ kind: Conversation["kind"]; hasRows: number }>(
      `select kind, exists(select 1 from conversation_messages where conversation_id = ${sqlString(id)}) as hasRows from conversations where id = ${sqlString(id)} limit 1;`
    );
    if (!chat) return undefined;
    if (chat.hasRows > 0) {
      const rows = await this.storage.sqlite.queryJson<{ sequence: number; filesHex: string | null; imagesHex: string | null }>(
        `
          select
            sequence,
            hex(json_extract(payload_json, '$.metadata.fileAttachments')) as filesHex,
            hex(json_extract(payload_json, '$.metadata.imageAttachments')) as imagesHex
          from conversation_messages
          where conversation_id = ${sqlString(id)}
            and instr(payload_json, 'Attachments"') > 0
            and (
              json_type(payload_json, '$.metadata.fileAttachments') = 'array'
              or json_type(payload_json, '$.metadata.imageAttachments') = 'array'
            )
          order by sequence desc;
        `
      );
      return {
        kind: chat.kind,
        rows: rows.map((row) => ({
          ...(row.filesHex ? { fileAttachments: parseHexJson<unknown>(row.filesHex, `conversation attachment files ${id}:${row.sequence}`) } : {}),
          ...(row.imagesHex ? { imageAttachments: parseHexJson<unknown>(row.imagesHex, `conversation attachment images ${id}:${row.sequence}`) } : {})
        }))
      };
    }
    const legacy = await this.readWholeConversation(id);
    if (!legacy) return undefined;
    return {
      kind: legacy.kind,
      rows: [...legacy.messages].reverse().map((message) => ({
        fileAttachments: message.metadata?.fileAttachments,
        imageAttachments: message.metadata?.imageAttachments
      }))
    };
  }

  // The conversation is assembled from its body plus its message rows. The old
  // full `payload_json` copy is no longer written — it duplicated everything the
  // rows already hold, and rewriting it cost megabytes on every save — so it is
  // only read for rows that predate this change and have no body yet.
  async readWholeConversation(id: string): Promise<Conversation | undefined> {
    const bodyJson = await this.storage.sqlite.queryText(
      `select coalesce(nullif(body_json, ''), payload_json) from conversations where id = ${sqlString(id)} limit 1;`
    );
    if (!bodyJson) {
      return undefined;
    }
    const conversation = JSON.parse(bodyJson) as Conversation;
    const rows = await this.readAllConversationMessages(id);
    // No rows but the parsed copy has messages means this row still predates the
    // split and was never backfilled — that legacy payload is then the only
    // place the messages exist, so it wins. Anything else takes the rows.
    const legacyPayloadIsTheOnlySource = rows.length === 0 &&
      Array.isArray(conversation.messages) &&
      conversation.messages.length > 0;
    if (!legacyPayloadIsTheOnlySource) {
      conversation.messages = rows;
    }
    conversation.metadata = clearLegacyAccordState(conversation.metadata);
    sanitizeConversationWarnings(conversation);
    return conversation;
  }

  private async readAllConversationMessages(id: string): Promise<ChatMessage[]> {
    const rows = await this.storage.sqlite.queryJson<{ sequence: number; payloadHex: string }>(
      `
        select sequence, hex(payload_json) as payloadHex
        from conversation_messages
        where conversation_id = ${sqlString(id)}
        order by sequence;
      `
    );
    return rows.map((row) =>
      parseHexJson<ChatMessage>(row.payloadHex, `conversation message ${id}:${row.sequence}`)
    );
  }

  async openConversation(
    id: string, limit?: number, page?: { beforeMessageId?: string; repairRanges?: ConversationWindowRanges; isolatedIds?: string[] }
  ): Promise<(ConversationOpenResult & { pendingRecovery: boolean; pendingReplyRunIds: (string | null)[]; saveToken?: string }) | undefined> {
    if (page?.repairRanges?.length) return this.repairWindow(id, limit, page.repairRanges, page.isolatedIds);
    await this.storage.schema.init();
    const chat = sqlString(id);
    const size = normalizeMessagePageLimit(limit);
    const before = page?.beforeMessageId?.trim();
    const cursor = before ? `and sequence < (select sequence from conversation_messages where conversation_id = ${chat} and message_id = ${sqlString(before)})` : "";
    // One SQLite statement holds one read snapshot across the body, count,
    // pending-row probe and window. Each output row is a single JSON line.
    const raw = await this.storage.sqlite.queryText(`
      select json_array(json(coalesce(nullif(body_json, ''), payload_json)), save_token,
        (select count(*) from conversation_messages where conversation_id = ${chat}),
        (select json_group_array(json_extract(payload_json, '$.metadata.runId')) from conversation_messages where conversation_id = ${chat}
          and ${pendingReplyRowHintSql("payload_json")} and json_extract(payload_json, '$.status') = 'pending'
          and json_extract(payload_json, '$.role') = 'participant'),
        exists(select 1 from conversation_messages where conversation_id = ${chat} and ${openRequestRowHint}
          and (json_extract(payload_json, '$.metadata.participantRequest.status') in ('running', 'resuming_requester')
            or exists(select 1 from json_each(payload_json, '$.metadata.participantRequest.items') where json_extract(value, '$.status') = 'pending_approval'))))
        from conversations where id = ${chat}
      union all select json_array(sequence, json(payload_json)) from
        (select sequence, payload_json from conversation_messages where conversation_id = ${chat} ${cursor}
         order by sequence desc limit ${size + 1});`);
    if (!raw) return undefined;
    const [header, ...lines] = raw.split("\n");
    const [conversation, saveToken, total, pendingReplyRunIds, pending] = JSON.parse(header) as [Conversation, string | null, number, (string | null)[], number];
    const rows = lines.slice(0, size).reverse().map((line) => JSON.parse(line) as [number, ChatMessage]);
    conversation.metadata = clearLegacyAccordState(conversation.metadata);
    sanitizeConversationWarnings(conversation);
    conversation.messages = rows.map((row) => row[1]);
    return {
      conversation, pendingReplyRunIds, pendingRecovery: Boolean(pending), saveToken: saveToken ?? undefined,
      messagePage: { totalMessages: total, oldestSequence: rows[0]?.[0], newestSequence: rows.at(-1)?.[0], hasMoreBefore: lines.length > size }
    };
  }

  private async repairWindow(id: string, limit: number | undefined, ranges: ConversationWindowRanges, isolatedIds: string[] = []) {
    const chat = sqlString(id);
    const anchors = ranges.flatMap((ids, group) => ids.map(key => [group, key] as const));
    for (const key of isolatedIds) anchors.push([-1, key]);
    for (;;) {
      const latest = await this.openConversation(id, limit);
      if (!latest || !latest.messagePage.hasMoreBefore) return latest;
      const tailStart = latest.messagePage.oldestSequence!;
      const tailIds = new Set(latest.conversation.messages.map(row => row.id));
      if (anchors.every(([, key]) => tailIds.has(key))) return latest;

      // Sequences shift on a splice. Resolve surviving IDs first, so deleting
      // either boundary cannot drop its neighbours or widen a distant search.
      const bounds = new Map<number, { lo: number; hi: number }>();
      const candidates: Array<number | { lo: number; hi: number }> = [];
      for (let at = 0; at < anchors.length; at += 256) {
        const batch = sqlString(JSON.stringify(anchors.slice(at, at + 256)));
        const positions = await this.storage.sqlite.queryJson<{ slot: number; lo: number; hi: number }>(
          `select json_extract(a.value, '$[0]') as slot, min(m.sequence) as lo, max(m.sequence) as hi
           from json_each(${batch}) a cross join conversation_messages m
           where m.conversation_id = ${chat} and m.message_id = json_extract(a.value, '$[1]')
           group by slot, case when json_extract(a.value, '$[0]') = -1 then m.sequence end;`);
        for (const { slot, lo, hi } of positions) {
          if (slot === -1) { candidates.push(lo); continue; }
          const prior = bounds.get(slot);
          bounds.set(slot, { lo: Math.min(prior?.lo ?? lo, lo), hi: slot === 0 ? tailStart - 1 : Math.max(prior?.hi ?? hi, hi) });
        }
      }
      const spans: Array<[number, number]> = [];
      const history: ChatMessage[] = [];
      const readSpans = async () => {
        if (!spans.length) return;
        const batch = sqlString(JSON.stringify(spans));
        const raw = await this.storage.sqlite.queryText(
          `select json(m.payload_json) from json_each(${batch}) r cross join conversation_messages m
           where m.conversation_id = ${chat} and m.sequence between json_extract(r.value, '$[0]') and json_extract(r.value, '$[1]')
           order by m.sequence;`);
        if (raw) for (const line of raw.split("\n")) history.push(JSON.parse(line) as ChatMessage);
        spans.length = 0;
      };
      // Join adjacent edited rows and page ranges. Even if every edit is
      // separated from its neighbours, retain at most 32 pending spans.
      for (const bound of bounds.values()) candidates.push(bound);
      const startOf = (entry: (typeof candidates)[number]) => typeof entry === "number" ? entry : entry.lo;
      candidates.sort((a, b) => startOf(a) - startOf(b));
      const oldestSequence = Math.min(startOf(candidates[0] ?? tailStart), tailStart);
      for (const entry of candidates) {
        const lo = startOf(entry);
        if (lo >= tailStart) break;
        const end = Math.min(typeof entry === "number" ? lo : entry.hi, tailStart - 1);
        const previous = spans.at(-1);
        if (previous && lo <= previous[1] + 1) previous[1] = Math.max(previous[1], end);
        else {
          if (spans.length >= 32) await readSpans();
          spans.push([lo, end]);
        }
      }
      await readSpans();
      // Every committed writer changes this token. Publish only one durable
      // version, including when a large selection needed several bounded reads.
      const token = await this.storage.sqlite.queryText(`select ':' || coalesce(save_token, '') from conversations where id = ${chat};`);
      if (token !== ":" + (latest.saveToken ?? "")) continue;
      return { ...latest, conversation: { ...latest.conversation, messages: history.concat(latest.conversation.messages) },
        messagePage: { ...latest.messagePage, oldestSequence, hasMoreBefore: oldestSequence > 0 } };
    }
  }

  async listConversationMessages(request: ConversationMessagePageRequest & { includeNextMessageId?: boolean }): Promise<ConversationMessagePage> {
    await this.storage.schema.init();
    const limit = normalizeMessagePageLimit(request.limit);
    const aroundMessageId = typeof request.aroundMessageId === "string" ? request.aroundMessageId.trim() : "";
    const beforeMessageId = typeof request.beforeMessageId === "string" ? request.beforeMessageId.trim() : "";
    let sequenceClause = "";
    if (beforeMessageId) {
      // Strictly before a message the reader already holds. An unknown id
      // answers with nothing rather than the latest page: the reader asked
      // for older history, and the latest page is not that.
      const targetRows = await this.storage.sqlite.queryJson<{ sequence: number }>(
        `
          select sequence
          from conversation_messages
          where conversation_id = ${sqlString(request.conversationId)}
            and message_id = ${sqlString(beforeMessageId)}
          limit 1;
        `
      );
      const targetSequence = targetRows[0]?.sequence;
      if (targetSequence === undefined) {
        const countRows = await this.storage.sqlite.queryJson<{ totalMessages: number }>(
          `select count(*) as totalMessages from conversation_messages where conversation_id = ${sqlString(request.conversationId)};`
        );
        return {
          messages: [],
          hasMoreBefore: false,
          totalMessages: countRows[0]?.totalMessages ?? 0
        };
      }
      sequenceClause = ` and sequence < ${Math.max(0, Math.floor(targetSequence))}`;
    } else if (aroundMessageId) {
      const targetRows = await this.storage.sqlite.queryJson<{ sequence: number }>(
        `
          select sequence
          from conversation_messages
          where conversation_id = ${sqlString(request.conversationId)}
            and message_id = ${sqlString(aroundMessageId)}
          limit 1;
        `
      );
      const targetSequence = targetRows[0]?.sequence;
      if (targetSequence === undefined) {
        const countRows = await this.storage.sqlite.queryJson<{ totalMessages: number }>(
          `select count(*) as totalMessages from conversation_messages where conversation_id = ${sqlString(request.conversationId)};`
        );
        return {
          messages: [],
          hasMoreBefore: false,
          totalMessages: countRows[0]?.totalMessages ?? 0
        };
      }
      sequenceClause = ` and sequence <= ${Math.max(0, Math.floor(targetSequence))}`;
    } else if (typeof request.beforeSequence === "number") {
      sequenceClause = ` and sequence < ${Math.max(0, Math.floor(request.beforeSequence))}`;
    }
    // Always return the newest candidate, even if it exceeds the budget on
    // its own. Every additional row must fit including its own payload.
    const maxBytes = request.fullPage === true ? Number.MAX_SAFE_INTEGER : HISTORY_PAGE_MAX_BYTES;
    const nextIdColumn = request.includeNextMessageId
      ? `, case when position = 1 then (select m.message_id from conversation_messages m
          where m.conversation_id = ${sqlString(request.conversationId)} and m.sequence = page.sequence + 1) end as nextMessageId` : "";
    const rows = await this.storage.sqlite.queryJson<{ sequence: number; payloadHex: string; windowRows?: number; nextMessageId?: string }>(
      `
        select sequence, hex(payload_json) as payloadHex, window_rows as windowRows${nextIdColumn} from (
          select sequence, payload_json, count(*) over () as window_rows,
            row_number() over (order by sequence desc) as position,
            sum(length(cast(payload_json as blob))) over (order by sequence desc rows unbounded preceding) as bytes_through
          from (
            select sequence, payload_json
            from conversation_messages
            where conversation_id = ${sqlString(request.conversationId)}${sequenceClause}
            order by sequence desc
            limit ${limit + 1}
          )
        ) as page
        where position = 1 or bytes_through <= ${maxBytes}
        order by sequence desc
        limit ${limit};
      `
    );
    const selectedRows = rows.slice(0, limit).reverse();
    const candidates = Math.max(rows.length, Number(rows[0]?.windowRows ?? 0));
    const countRows = await this.storage.sqlite.queryJson<{ totalMessages: number }>(
      `select count(*) as totalMessages from conversation_messages where conversation_id = ${sqlString(request.conversationId)};`
    );
    return {
      messages: selectedRows.map((row) =>
        parseHexJson<ChatMessage>(row.payloadHex, `conversation message ${request.conversationId}:${row.sequence}`)
      ),
      ...(rows[0]?.nextMessageId ? { nextMessageId: rows[0].nextMessageId } : {}),
      oldestSequence: selectedRows[0]?.sequence,
      newestSequence: selectedRows[selectedRows.length - 1]?.sequence,
      hasMoreBefore: candidates > selectedRows.length,
      totalMessages: countRows[0]?.totalMessages ?? selectedRows.length
    };
  }

  /** Whether a member has a finished reply in a chat (the rule of
   *  isFinishedMemberReply): it ran there, so its device holds a session to
   *  fork (Fork to new chat from the phone). Read newest first, stopping at
   *  the first; a member that never answered reads the chat's messages once
   *  (when the phone's menu opens, never per list). */
  async conversationParticipantAnswered(conversationId: string, participantId: string): Promise<boolean> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<{ found: number }>(
      `select 1 as found from conversation_messages
        where conversation_id = ${sqlString(conversationId)}
          and json_extract(payload_json, '$.role') = 'participant'
          and json_extract(payload_json, '$.participantId') = ${sqlString(participantId)}
          and coalesce(json_extract(payload_json, '$.status'), '') <> 'pending'
          and coalesce(json_extract(payload_json, '$.metadata.serverPlaceholder'), 0) <> 1
        order by sequence desc limit 1;`
    );
    return rows.length > 0;
  }

  /** The member's newest reply that ended a turn of its CLI (the rule of
   *  isMemberTurnEnd: not one whose turn went on in the next reply), as Fork
   *  to new chat keeps it (forkSeenReplyOf): where the copy ends. Read newest
   *  first, stopping at the first, and only the fields the cut needs (a reply
   *  can carry a long transcript). */
  async conversationLastTurnEnd(conversationId: string, participantId: string): Promise<ChatForkSeenReply | undefined> {
    return (await this.turnEnd(conversationId, participantId))?.seen;
  }

  /**
   * Fork from here (the rule of forkFromMessagePoint), read from the whole
   * chat as saved: the message, the member it forks, the member's turn end
   * the copy is cut at (that reply, or the last before a User's message),
   * and whether a turn of the member ended, or its session was compacted,
   * after it. Only the fields the rule needs.
   */
  async conversationForkPoint(conversationId: string, messageId: string): Promise<ForkFromMessagePoint | undefined> {
    await this.storage.schema.init();
    const [target] = await this.storage.sqlite.queryJson<TurnEndRow & { role?: string; participantId?: string; status?: string; placeholder?: number; delivered?: string; asked?: string }>(
      `select ${TURN_END_FIELDS},
              json_extract(payload_json, '$.role') as role,
              json_extract(payload_json, '$.participantId') as participantId,
              json_extract(payload_json, '$.status') as status,
              json_extract(payload_json, '$.metadata.serverPlaceholder') as placeholder,
              json_extract(payload_json, '$.metadata.deliveryTargets') as delivered,
              json_extract(payload_json, '$.metadata.askedParticipantIds') as asked
         from conversation_messages
        where conversation_id = ${sqlString(conversationId)} and message_id = ${sqlString(messageId)} limit 1;`
    );
    if (!target) return undefined;
    const list = (text: string | undefined): unknown => { try { return typeof text === "string" ? JSON.parse(text) : undefined; } catch { return undefined; } };
    const view = this.turnEndView(target, target.participantId ?? "");
    const participantId = forkFromMessageMember({
      ...view, role: target.role ?? "", ...(target.status ? { status: target.status } : {}),
      metadata: { ...view.metadata, serverPlaceholder: target.placeholder === 1, deliveryTargets: list(target.delivered), askedParticipantIds: list(target.asked) }
    });
    if (!participantId) return undefined;
    const end = target.role === "user"
      ? await this.turnEnd(conversationId, participantId, `and sequence < ${Number(target.sequence)}`)
      : { sequence: Number(target.sequence), seen: forkSeenReplyOf(view) };
    const after = `and sequence > ${end ? end.sequence : Number(target.sequence)}`;
    const compactions = end ? await this.storage.sqlite.queryJson<{ found: number }>(
      `select 1 as found from conversation_messages
        where conversation_id = ${sqlString(conversationId)} ${after}
          and json_extract(payload_json, '$.role') = 'system'
          and json_extract(payload_json, '$.metadata.compaction.outcome') = 'completed'
          and json_extract(payload_json, '$.metadata.compaction.participantId') = ${sqlString(participantId)}
        limit 1;`
    ) : [];
    return {
      participantId,
      kind: target.role === "user" ? "user" : "reply",
      ...(end ? { seen: end.seen } : {}),
      latest: !end || !await this.turnEnd(conversationId, participantId, after),
      compactedAfter: compactions.length > 0
    };
  }

  /** The member's newest turn end among its replies in `range` (an SQL
   *  condition on their sequence), with where it is. */
  private async turnEnd(conversationId: string, participantId: string, range = ""): Promise<{ sequence: number; seen: ChatForkSeenReply } | undefined> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<TurnEndRow>(
      `select ${TURN_END_FIELDS}
         from conversation_messages
        where conversation_id = ${sqlString(conversationId)} ${range}
          and json_extract(payload_json, '$.role') = 'participant'
          and json_extract(payload_json, '$.participantId') = ${sqlString(participantId)}
          and coalesce(json_extract(payload_json, '$.status'), '') <> 'pending'
          and coalesce(json_extract(payload_json, '$.metadata.serverPlaceholder'), 0) <> 1
          and coalesce(json_type(payload_json, '$.metadata.turnContinues'), '') <> 'true'
          and (json_type(payload_json, '$.metadata.workedMs') in ('integer', 'real')
            or (json_type(payload_json, '$.metadata.sessionCut.sessionId') = 'text'
              and json_type(payload_json, '$.metadata.sessionCut.at') = 'text'))
        order by sequence desc limit 20;`
    );
    // The first that ends a turn by the shared rule (the query narrows to
    // the same, but a cut it cannot use is skipped, as on the phone's view).
    for (const row of rows) {
      const view = row && typeof row.id === "string" ? this.turnEndView(row, participantId) : undefined;
      if (view && isMemberTurnEnd(view, participantId)) return { sequence: Number(row.sequence), seen: forkSeenReplyOf(view) };
    }
    return undefined;
  }

  private turnEndView(row: TurnEndRow, participantId: string): ForkReplyView {
    let sessionCut: unknown;
    try {
      sessionCut = typeof row.sessionCut === "string" ? JSON.parse(row.sessionCut) : undefined;
    } catch {
      sessionCut = undefined;
    }
    return {
      id: row.id,
      role: "participant",
      participantId,
      ...(typeof row.createdAt === "string" ? { createdAt: row.createdAt } : {}),
      metadata: {
        ...(typeof row.turnStartedAt === "string" ? { turnStartedAt: row.turnStartedAt } : {}),
        ...(typeof row.workedMs === "number" ? { workedMs: row.workedMs } : {}),
        ...(sessionCut !== undefined ? { sessionCut } : {}),
        ...(row.turnContinues === 1 ? { turnContinues: true } : {})
      }
    };
  }

  /** One message of a chat by its id: a single read through the chat's
   *  message-id index, for readers that need nothing around it. */
  async conversationMessageById(conversationId: string, messageId: string): Promise<ChatMessage | undefined> {
    await this.storage.schema.init();
    const rows = await this.storage.sqlite.queryJson<{ sequence: number; payloadHex: string }>(
      `select sequence, hex(payload_json) as payloadHex from conversation_messages
        where conversation_id = ${sqlString(conversationId)} and message_id = ${sqlString(messageId)} limit 1;`
    );
    return rows[0] ? parseHexJson<ChatMessage>(rows[0].payloadHex, `message ${conversationId}:${rows[0].sequence}`) : undefined;
  }
}
