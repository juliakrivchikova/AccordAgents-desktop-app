import {
  SCRIPT_MAX_HELD_MESSAGES, SCRIPT_MAX_MESSAGES_PER_RUN, SCRIPT_MESSAGE_MAX_CHARS,
  type ScriptApiPostMessageRequest, type ScriptApiPostMessageResult
} from "../../../../shared/scripts";
import type { ScriptRecord } from "../../scriptStore";
import { DAY_MS, MAX_MENTIONS } from "../constants";
import { pruneRate } from "../records/scriptRules";
import { errorMessage, iso, redactScriptOutput } from "../scriptText";
import { type RunningScript, ScriptApiError, type ScriptChatInfo } from "../types";
import type { ScriptModules } from "../modules";
import type { ScriptDependencies } from "../dependencies";
import { followUpOfTask } from "./heldMessages";
import { countPost, overHourlyLimit, uncountPost } from "./postLimits";

/** Messages a script posts into its chat. */
export class ScriptPosts {
  constructor(
    private readonly scripts: Pick<ScriptModules, "heldMessages" | "scriptHost" | "scriptRuns">,
    private readonly deps: Pick<ScriptDependencies, "now" | "options">
  ) {}

  // ------------------------------------------------------------ script API

  /** `POST /script-api/messages` from a running script. */
  async postFromScript(context: { scriptId: string; runId: string }, body: unknown): Promise<ScriptApiPostMessageResult> {
    const run = this.scripts.scriptRuns.running.get(context.scriptId);
    if (!run || run.runId !== context.runId) throw new ScriptApiError(403, "This run has ended; its token is no longer valid.");
    const record = await this.deps.options.store.readRecord(context.scriptId);
    if (!record?.approvedHash) throw new ScriptApiError(403, "The script is not approved.");
    const request = (body ?? {}) as Partial<ScriptApiPostMessageRequest>;
    if (typeof request.chatId !== "string" || !record.permissions.chatIds.includes(request.chatId)) {
      throw new ScriptApiError(403, "This script may not post to that chat.");
    }
    if (typeof request.text !== "string" || !request.text.trim()) throw new ScriptApiError(400, "text is required.");
    if (request.text.length > SCRIPT_MESSAGE_MAX_CHARS) throw new ScriptApiError(400, `text is at most ${SCRIPT_MESSAGE_MAX_CHARS} characters.`);
    const mentions = request.mentions ?? [];
    if (!Array.isArray(mentions) || mentions.length > MAX_MENTIONS || mentions.some((item) => typeof item !== "string")) {
      throw new ScriptApiError(400, `mentions is a list of at most ${MAX_MENTIONS} member handles.`);
    }
    const idempotencyKey = request.idempotencyKey;
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !idempotencyKey.trim() || idempotencyKey.length > 200)) {
      throw new ScriptApiError(400, "idempotencyKey is text of at most 200 characters.");
    }
    if (idempotencyKey) {
      const rate = await this.deps.options.store.readRate(context.scriptId);
      const previous = rate.idempotency[idempotencyKey];
      if (previous && this.deps.now() - Date.parse(previous.at) < DAY_MS) {
        return { ok: true, status: "duplicate", ...(previous.messageId ? { messageId: previous.messageId } : {}) };
      }
    }
    if (run.messagesSent + run.messagesInFlight >= SCRIPT_MAX_MESSAGES_PER_RUN) {
      throw new ScriptApiError(429, `A run may post at most ${SCRIPT_MAX_MESSAGES_PER_RUN} messages; batch what you found into one message.`);
    }
    // Counted before the first await, so concurrent posts cannot all pass.
    run.messagesInFlight += 1;
    try {
      const result = await this.postFromScriptAccepted(context, run, record, request as Partial<ScriptApiPostMessageRequest> & { chatId: string; text: string }, mentions as string[], idempotencyKey);
      if (result.status === "posted") run.messagesSent += 1;
      return result;
    } finally {
      run.messagesInFlight -= 1;
    }
  }

  private async postFromScriptAccepted(
    context: { scriptId: string; runId: string },
    run: RunningScript,
    record: ScriptRecord,
    request: Partial<ScriptApiPostMessageRequest> & { chatId: string; text: string },
    mentions: string[],
    idempotencyKey: string | undefined
  ): Promise<ScriptApiPostMessageResult> {
    const chat = await this.deps.options.chat.describeChat(request.chatId);
    if (!chat) throw new ScriptApiError(404, "That chat no longer exists.");
    if (chat.archived) throw new ScriptApiError(409, "That chat is archived.");
    const participantIds = this.resolveMentions(record, chat, mentions);
    // A key value never reaches a chat through the script's own message.
    const text = redactScriptOutput(request.text.trim(), run.secretValues);

    // Reserve under the lock; post outside it, so one slow chat save never
    // holds this script's queue (or the scheduler waiting on it).
    const reservation = await this.deps.options.store.withScript(context.scriptId, async () => {
      const now = this.deps.now();
      const rate = await this.deps.options.store.readRate(context.scriptId);
      pruneRate(rate, now);
      if (idempotencyKey && rate.idempotency[idempotencyKey]) {
        const previous = rate.idempotency[idempotencyKey]!;
        return { kind: "duplicate" as const, messageId: previous.messageId };
      }
      const over = overHourlyLimit(rate, record.permissions.maxWakeupsPerHour, participantIds.length > 0);
      const held = await this.deps.options.store.readHeld(context.scriptId);
      if (over || this.scripts.heldMessages.waitsBehind(held, { chatId: chat.id, participantIds })) {
        const item = await this.scripts.heldMessages.hold(context.scriptId, { chatId: chat.id, text, participantIds }, held);
        if (!item) return { kind: "full" as const };
        if (idempotencyKey) rate.idempotency[idempotencyKey] = { status: "held", at: iso(now) };
        await this.deps.options.store.writeRate(context.scriptId, rate);
        return { kind: "held" as const, heldId: item.id, heldCount: held.length, over };
      }
      const at = countPost(rate, now, participantIds.length > 0);
      if (idempotencyKey) rate.idempotency[idempotencyKey] = { status: "posting", at };
      await this.deps.options.store.writeRate(context.scriptId, rate);
      return { kind: "post" as const, at };
    });
    if (reservation.kind === "duplicate") {
      return { ok: true, status: "duplicate", ...(reservation.messageId ? { messageId: reservation.messageId } : {}) };
    }
    if (reservation.kind === "full") {
      throw new ScriptApiError(429, `${SCRIPT_MAX_HELD_MESSAGES} messages already wait for this task's hourly limit; nothing more is accepted until they go out.`);
    }
    if (reservation.kind === "held") {
      // The limit allows one more: it goes out now with the ones before it.
      const messageId = reservation.over ? undefined : (await this.scripts.heldMessages.deliverDue(record)).get(reservation.heldId);
      if (messageId) return { ok: true, status: "posted", messageId };
      this.scripts.scriptHost.changed();
      return { ok: true, status: "held", heldCount: reservation.heldCount };
    }
    let posted: { messageId: string };
    try {
      posted = await this.deps.options.chat.postScriptMessage({
        conversationId: chat.id,
        scriptId: record.id,
        scriptName: record.name,
        owner: { conversationId: record.createdInChatId, participantId: record.createdByParticipantId },
        content: text,
        participantIds,
        ...followUpOfTask(record, chat.id, participantIds)
      });
    } catch (error) {
      // Undo the reservation, so a retry is not refused as a duplicate.
      await this.deps.options.store.withScript(context.scriptId, async () => {
        const rate = await this.deps.options.store.readRate(context.scriptId);
        uncountPost(rate, reservation.at, participantIds.length > 0);
        if (idempotencyKey) delete rate.idempotency[idempotencyKey];
        await this.deps.options.store.writeRate(context.scriptId, rate);
      }).catch(() => undefined);
      throw new ScriptApiError(409, errorMessage(error));
    }
    if (idempotencyKey) {
      await this.deps.options.store.withScript(context.scriptId, async () => {
        const rate = await this.deps.options.store.readRate(context.scriptId);
        rate.idempotency[idempotencyKey] = { messageId: posted.messageId, status: "posted", at: reservation.at };
        await this.deps.options.store.writeRate(context.scriptId, rate);
      }).catch(() => undefined);
    }
    return { ok: true, status: "posted", messageId: posted.messageId };
  }

  private resolveMentions(record: ScriptRecord, chat: ScriptChatInfo, mentions: readonly string[]): string[] {
    const ids: string[] = [];
    for (const raw of mentions) {
      const key = raw.trim().replace(/^@/, "").toLowerCase();
      const participant = chat.participants.find((item) => item.id === raw.trim() || item.handle.toLowerCase() === key);
      if (!participant) throw new ScriptApiError(403, `@${key} is not a member of that chat.`);
      if (!record.permissions.participantIds.includes(participant.id)) {
        throw new ScriptApiError(403, `This script may not mention @${participant.handle}.`);
      }
      if (!ids.includes(participant.id)) ids.push(participant.id);
    }
    return ids;
  }
}
