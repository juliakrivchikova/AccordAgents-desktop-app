import { randomUUID } from "node:crypto";
import { SCRIPT_MAX_HELD_MESSAGES } from "../../../../shared/scripts";
import type { ChatScriptFollowUpLink } from "../../../../shared/types";
import type { ScriptHeldMessage, ScriptRecord } from "../../scriptStore";
import { DAY_MS, HELD_RETRY_MS, MERGED_MESSAGE_MAX_CHARS } from "../constants";
import { pruneRate } from "../records/scriptRules";
import { errorMessage, humanTime, iso } from "../scriptText";
import type { ScriptModules } from "../modules";
import type { ScriptDependencies } from "../dependencies";
import { countPost, overHourlyLimit, uncountPost } from "./postLimits";

/** Held messages that go out as one: to one chat, for the same members. */
export interface HeldGroup {
  chatId: string;
  participantIds: string[];
  items: ScriptHeldMessage[];
}

type Addressees = Pick<ScriptHeldMessage, "chatId" | "participantIds">;

const groupKey = (message: Addressees): string => JSON.stringify([message.chatId, [...message.participantIds].sort()]);

/** What waits, put together the way it goes out: everything for the same
 *  members of a chat in one message, oldest first. Only a message that would
 *  grow past what one turn can read is followed by a second one. */
export function heldGroups(held: readonly ScriptHeldMessage[]): HeldGroup[] {
  const groups: HeldGroup[] = [];
  const open = new Map<string, { group: HeldGroup; chars: number }>();
  for (const item of held) {
    const key = groupKey(item);
    const current = open.get(key);
    if (current && current.chars + item.text.length <= MERGED_MESSAGE_MAX_CHARS) {
      current.group.items.push(item);
      current.chars += item.text.length;
      continue;
    }
    const group: HeldGroup = { chatId: item.chatId, participantIds: item.participantIds, items: [item] };
    groups.push(group);
    open.set(key, { group, chars: item.text.length });
  }
  return groups;
}

/** The one message a group goes out as: what each said and when. */
export function mergedHeldText(items: readonly ScriptHeldMessage[], timeZone: string | undefined): string {
  const head = items.length === 1
    ? "This message waited for the task's hourly limit."
    : `${items.length} messages waited for the task's hourly limit; here they are together, oldest first.`;
  return [head, ...items.map((item) => `[${humanTime(Date.parse(item.createdAt), timeZone)}]\n${item.text}`)].join("\n\n");
}

/** A message of a task its creator made answering a request, that wakes the
 *  creator in the chat it was made in: its replies follow that request up. */
export function followUpOfTask(record: ScriptRecord, chatId: string, participantIds: readonly string[]): { followUpOf?: ChatScriptFollowUpLink } {
  return record.createdForRequestMessageId && chatId === record.createdInChatId && participantIds.includes(record.createdByParticipantId)
    ? { followUpOf: { requestMessageId: record.createdForRequestMessageId, participantId: record.createdByParticipantId } }
    : {};
}

/** Messages over a task's hourly limits (the User, 2026-12-26): they wait
 *  for nobody, and go out by themselves, put together, as soon as the limit
 *  lets one more message through. */
export class HeldMessages {
  /** A task's deliveries one after another: the scheduler's and the User's
   *  Release never post the same message twice. */
  private readonly delivering = new Map<string, Promise<unknown>>();
  /** After a failed delivery: when the next one is tried. */
  private readonly retryAt = new Map<string, number>();

  constructor(
    private readonly scripts: Pick<ScriptModules, "scriptHealth" | "scriptHost" | "scriptRecords">,
    private readonly deps: Pick<ScriptDependencies, "now" | "options">
  ) {}

  /** Puts a message behind the ones waiting; undefined when too many wait.
   *  Called under the task's lock. */
  async hold(scriptId: string, message: Omit<ScriptHeldMessage, "id" | "createdAt">, held: ScriptHeldMessage[]): Promise<ScriptHeldMessage | undefined> {
    if (held.length >= SCRIPT_MAX_HELD_MESSAGES) return undefined;
    const item: ScriptHeldMessage = { id: randomUUID(), ...message, createdAt: iso(this.deps.now()) };
    held.push(item);
    await this.deps.options.store.writeHeld(scriptId, held);
    return item;
  }

  /** Whether earlier messages for the same members still wait: the next one
   *  goes behind them, never ahead. */
  waitsBehind(held: readonly ScriptHeldMessage[], message: Addressees): boolean {
    return held.some((item) => groupKey(item) === groupKey(message));
  }

  /** What the limit lets out now. Returns the message each delivered held
   *  message went out in. */
  async deliverDue(record: ScriptRecord): Promise<Map<string, string>> {
    if (this.deps.now() < (this.retryAt.get(record.id) ?? 0)) return new Map();
    return this.oneAtATime(record.id, async () => (await this.deliver(record.id, false)).delivered);
  }

  /** The User's Release: everything now, whatever the limit. What cannot be
   *  posted (its member left the chat) stays held, and is reported. */
  async releaseAll(id: string): Promise<void> {
    await this.scripts.scriptRecords.requireSettled(id);
    const { failures } = await this.oneAtATime(id, () => this.deliver(id, true));
    if (failures.count > 0) {
      throw new Error(`${failures.count} held ${failures.count === 1 ? "message" : "messages"} could not be posted and stay held: ${failures.reason}`);
    }
  }

  async discardAll(id: string): Promise<void> {
    await this.scripts.scriptRecords.requireSettled(id);
    await this.oneAtATime(id, () => this.deps.options.store.withScript(id, async () => {
      await this.deps.options.store.writeHeld(id, []);
      await this.noteFailure(id, undefined);
    }));
    this.scripts.scriptHost.changed();
  }

  /** Does something while no delivery of the task is under way. */
  whileQuiet<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.oneAtATime(id, work);
  }

  private oneAtATime<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (this.delivering.get(id) ?? Promise.resolve()).catch(() => undefined).then(work);
    const settled = run.catch(() => undefined);
    this.delivering.set(id, settled);
    void settled.then(() => { if (this.delivering.get(id) === settled) this.delivering.delete(id); });
    return run;
  }

  private async deliver(id: string, now: boolean): Promise<{ delivered: Map<string, string>; failures: { count: number; reason: string } }> {
    const delivered = new Map<string, string>();
    const failures = { count: 0, reason: "" };
    const record = await this.deps.options.store.readRecord(id);
    if (!record || record.moving) return { delivered, failures };
    const held = await this.dropExpired(record);
    if (held.length === 0) return { delivered, failures };
    for (const group of heldGroups(held)) {
      const wakes = group.participantIds.length > 0;
      const counted = await this.count(record, wakes, now);
      if (!counted) continue;
      try {
        const posted = await this.deps.options.chat.postScriptMessage({
          conversationId: group.chatId,
          scriptId: id,
          scriptName: record.name,
          owner: { conversationId: record.createdInChatId, participantId: record.createdByParticipantId },
          content: mergedHeldText(group.items, record.schedule.kind === "cron" ? record.schedule.timeZone : undefined),
          participantIds: group.participantIds,
          ...followUpOfTask(record, group.chatId, group.participantIds)
        });
        for (const item of group.items) delivered.set(item.id, posted.messageId);
      } catch (error) {
        failures.count += group.items.length;
        failures.reason ||= errorMessage(error);
        await this.uncount(id, counted, wakes);
        continue;
      }
      await this.remove(id, group.items);
    }
    if (failures.count > 0) {
      this.retryAt.set(id, this.deps.now() + HELD_RETRY_MS);
      this.scripts.scriptHost.log("scripts.held.failed", { scriptId: id, count: failures.count, message: failures.reason });
    } else {
      this.retryAt.delete(id);
    }
    if (failures.count > 0 || delivered.size > 0) {
      await this.deps.options.store.withScript(id, () => this.noteFailure(id, failures.reason || undefined));
      this.scripts.scriptHost.changed();
    }
    return { delivered, failures };
  }

  /** What waited a day could not be posted (or its task was off): it is
   *  dropped, and the chat says so. */
  private async dropExpired(record: ScriptRecord): Promise<ScriptHeldMessage[]> {
    const { kept, dropped, reason } = await this.deps.options.store.withScript(record.id, async () => {
      const rows = await this.deps.options.store.readHeld(record.id);
      const fresh = rows.filter((item) => this.deps.now() - Date.parse(item.createdAt) < DAY_MS);
      if (fresh.length < rows.length) await this.deps.options.store.writeHeld(record.id, fresh);
      return { kept: fresh, dropped: rows.length - fresh.length, reason: (await this.deps.options.store.readRuntime(record.id)).heldError };
    });
    if (dropped > 0) {
      await this.scripts.scriptHealth.notice(record.id,
        `Dropped ${dropped} ${dropped === 1 ? "message" : "messages"} that waited longer than a day${reason ? ` because posting failed: ${reason}` : "."}`);
      this.scripts.scriptHost.changed();
    }
    return kept;
  }

  /** Counts the message against the hourly limits; undefined while they keep it waiting. */
  private count(record: ScriptRecord, wakes: boolean, now: boolean): Promise<string | undefined> {
    return this.deps.options.store.withScript(record.id, async () => {
      const at = this.deps.now();
      const rate = await this.deps.options.store.readRate(record.id);
      pruneRate(rate, at);
      if (!now && overHourlyLimit(rate, record.permissions.maxWakeupsPerHour, wakes)) return undefined;
      const counted = countPost(rate, at, wakes);
      await this.deps.options.store.writeRate(record.id, rate);
      return counted;
    });
  }

  private async uncount(id: string, at: string, wakes: boolean): Promise<void> {
    await this.deps.options.store.withScript(id, async () => {
      const rate = await this.deps.options.store.readRate(id);
      uncountPost(rate, at, wakes);
      await this.deps.options.store.writeRate(id, rate);
    }).catch(() => undefined);
  }

  /** Deleted meanwhile: writing would bring its folder back. */
  private async remove(id: string, items: readonly ScriptHeldMessage[]): Promise<void> {
    const gone = new Set(items.map((item) => item.id));
    await this.deps.options.store.withScript(id, async () => {
      if (!await this.deps.options.store.readRecord(id)) return;
      const rows = await this.deps.options.store.readHeld(id);
      await this.deps.options.store.writeHeld(id, rows.filter((row) => !gone.has(row.id)));
    });
  }

  /** Why the last delivery failed, for Settings; cleared by a good one. */
  private async noteFailure(id: string, reason: string | undefined): Promise<void> {
    if (!await this.deps.options.store.readRecord(id)) return;
    const runtime = await this.deps.options.store.readRuntime(id);
    if (runtime.heldError === reason) return;
    runtime.heldError = reason;
    await this.deps.options.store.writeRuntime(id, runtime);
  }
}
