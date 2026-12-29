import { isRecord } from "../../../../shared/stableJson";
import type { SessionExportResult, SessionInsertKind, SessionInsertsMode, SessionSnapshotItem, SessionSnapshotPart, SessionUnknownKind } from "../../../../shared/types";
import { SessionInsertTally } from "./inserts";
import { blocked } from "./types";

type ToolCallItem = Extract<SessionSnapshotItem, { type: "tool_call" }>;
type ToolResultItem = Extract<SessionSnapshotItem, { type: "tool_result" }>;

/** Kinds told of one session: more than this is no format a CLI has. */
const UNKNOWN_KINDS_TOLD = 20;
/** Fields that say nothing to a model: ids, times, signatures, the kind itself (named apart). */
const UNSAID_FIELD = /^(?:type|timestamp|signature|uuid)$|(?:^|_)(?:ids?|uuid)$|(?:Ids?|IDs?|Uuid|UUID)$/;
/** Fields that are the words themselves: alone in a record they need no name. */
const WORDS_FIELD = new Set(["text", "content", "message", "prompt"]);
/** Encoded bytes (a picture, a document, an encrypted text), never words: as they are or in a data URL. */
const ENCODED_BYTES = /^(?:data:[^,]{0,200},)?[A-Za-z0-9+/_=-]{256,}$/;
/** Encoded bytes broken into lines have lines of one length, at least this. */
const ENCODED_LINE = 60;

/** The mark on a part that goes as text not in the words its CLI's model got; the first turn's note names it (forkNotes.ts). */
export function movedMark(cli: string): string {
  return `[Moved from ${cli}, not word for word]`;
}

function isEncodedBytes(value: string): boolean {
  const lines = value.trim().split(/\r?\n/);
  const wrapped = lines.length === 1 || (lines[0].length >= ENCODED_LINE && lines.slice(0, -1).every((line) => line.length === lines[0].length));
  return wrapped && ENCODED_BYTES.test(lines.join(""));
}

/**
 * The words a CLI's record keeps, whatever its shape: its text when that is
 * all it has, else its fields as JSON; undefined when it keeps none. Bytes
 * are named by their size, ids and times left out.
 */
export function recordWords(record: unknown): string | undefined {
  let found = false;
  const kept = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (!value.trim()) return undefined;
      if (isEncodedBytes(value)) return `[${value.length} characters of data]`;
      found = true;
      return value;
    }
    if (Array.isArray(value)) {
      const items = value.map(kept).filter((item) => item !== undefined);
      if (items.length === 0) return undefined;
      return items.every((item) => typeof item === "string") ? items.join("\n") : items;
    }
    if (!isRecord(value)) return value ?? undefined;
    const fields = Object.entries(value).flatMap(([key, field]): Array<[string, unknown]> => {
      const said = UNSAID_FIELD.test(key) ? undefined : kept(field);
      return said === undefined ? [] : [[key, said]];
    });
    if (fields.length === 0) return undefined;
    return fields.length === 1 && WORDS_FIELD.has(fields[0][0]) ? fields[0][1] : Object.fromEntries(fields);
  };
  const words = kept(record);
  if (!found) return undefined;
  return typeof words === "string" ? words : JSON.stringify(words);
}

/** A kind's name for a sentence: its letters, digits, `_` and `-` only. */
function kindName(type: unknown): string {
  const name = typeof type === "string" || typeof type === "number" ? String(type).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) : "";
  return name || "unnamed";
}

/**
 * What a CLI's record holds that no snapshot item has a form for, by one rule
 * for every reader (decisions-for-review.md items 22, 26, 29 and 37): a
 * record or item of a kind the app does not know, a document, a call left
 * without a result. None of them stops the session from moving: it goes as
 * text with what the record keeps of it, marked, or is left out, as the User
 * chose, and is counted either way. Only an export without a choice (a new
 * session read back) stops at one.
 */
export class UncarriedParts {
  readonly tally = new SessionInsertTally();
  /** Items a reader added on top of the conversation: `settled` finds their place. */
  private readonly added = new Set<SessionSnapshotItem>();
  private readonly said = new Set<string>();
  private readonly unknownMet = new Map<string, SessionUnknownKind>();

  /** `cliVersion` is the one that wrote the record, as far as it is known. */
  constructor(private readonly cli: string, readonly mode: SessionInsertsMode | undefined, public cliVersion?: string) {}

  /** What an export's answer says it met: the inserts, counted, and the kinds the app does not know, by name only (told to its makers). */
  found(): Pick<Extract<SessionExportResult, { ok: true }>, "inserts" | "unknownKinds"> {
    const inserts = this.tally.summary();
    return { ...(inserts ? { inserts } : {}), ...(this.unknownMet.size > 0 ? { unknownKinds: [...this.unknownMet.values()] } : {}) };
  }

  /** A kind the app does not know was met, whether or not anything of it moves. `place` is where the CLI keeps it (a record, a block, a part). */
  meet(place: string, type: unknown): void {
    if (this.unknownMet.size >= UNKNOWN_KINDS_TOLD) return;
    const kind = `${place}.${typeof type === "string" || typeof type === "number" ? String(type).slice(0, 100) : ""}`;
    this.unknownMet.set(`${this.cliVersion ?? ""} ${kind}`, { kind, ...(this.cliVersion ? { cliVersion: this.cliVersion } : {}) });
  }

  /** A part of an unknown kind in the place it has in a message or a result. */
  unknownPart(place: string, type: unknown, id: string, record: unknown): SessionSnapshotPart[] {
    this.meet(place, type);
    return this.part("note", id, this.unknownWhat(place, type), recordWords(record));
  }

  /** A record or an item of an unknown kind, as a message of its own. */
  unknownItem(place: string, type: unknown, id: string, record: unknown): SessionSnapshotItem[] {
    this.meet(place, type);
    return this.note(id, this.unknownWhat(place, type), recordWords(record));
  }

  /** What no other CLI can open (a PDF, a sound, a picture not kept in the record): what the record says about it, in its place. */
  attachment(id: string, what: string, words?: string): SessionSnapshotPart[] {
    return this.part("attachment", id, `${what} was here; it could not move`, words);
  }

  /** A picture the record holds in no message of the User's (in a reply of the model's): every CLI takes one only from the User, so it says whose it is not. */
  strayPicture(id: string, picture: SessionSnapshotPart): SessionSnapshotPart[] {
    const said = this.part("note", id, `A picture ${this.cli}'s record holds here, not sent by the user`);
    return said.length > 0 ? [...said, picture] : [];
  }

  /** The part as text in the place it has, or nothing when such parts are left out. */
  part(kind: SessionInsertKind, id: string, what: string, words?: string): SessionSnapshotPart[] {
    this.tally.add(kind, id, undefined, false);
    if (!this.mode) blocked("unsupported-item", `The ${this.cli} session holds a part only ${this.cli} has: ${what}.`);
    return this.mode === "text" ? [{ type: "text", text: `${movedMark(this.cli)} ${what}${words ? `:\n${words}` : "."}` }] : [];
  }

  /** The part as a message of its own, with `more` after its words. The same words again are the same note: said and counted once. */
  note(id: string, what: string, words?: string, more: SessionSnapshotPart[] = []): SessionSnapshotItem[] {
    const key = `${what}\n${words ?? ""}`;
    if (more.length === 0 && this.said.has(key)) return [];
    this.said.add(key);
    return this.message(this.part("note", id, what, words), more);
  }

  /** Parts already said (`part`, `attachment`) as a message of their own; none when they were left out. */
  message(parts: SessionSnapshotPart[], more: SessionSnapshotPart[] = []): SessionSnapshotItem[] {
    return parts.length > 0 ? this.place([{ type: "message", role: "user", parts: [...parts, ...more] }]) : [];
  }

  /** Items that are the CLI's inserts, not the conversation's own. */
  place(items: SessionSnapshotItem[]): SessionSnapshotItem[] {
    for (const item of items) this.added.add(item);
    return items;
  }

  /**
   * The items as every CLI takes them. A call left without a result gets the
   * one `recorded` has for it, else one that says it has none (Antigravity
   * and Claude's API refuse such a call, Codex answers it "aborted"); a
   * result of no call becomes a note; an added message never stands between a
   * call and its result. The conversation's own items keep their order.
   */
  settled(items: SessionSnapshotItem[], recorded: ReadonlyMap<string, ToolResultItem> = new Map()): SessionSnapshotItem[] {
    const { answered, answers } = pairedCalls(items);
    const out: SessionSnapshotItem[] = [];
    const open = new Set<ToolCallItem>();
    const unanswered: ToolCallItem[] = [];
    const waiting: SessionSnapshotItem[] = [];
    let last: SessionSnapshotItem | undefined;
    const close = (): void => {
      if (open.size > 0) return;
      for (const call of unanswered.splice(0)) out.push(recorded.get(call.id) ?? this.missingResult(call));
      out.push(...waiting.splice(0));
    };
    for (const item of items) {
      if (item.type === "tool_call") {
        // A call after a result is the next reply's.
        if (last?.type === "tool_result") close();
        if (answered.has(item)) open.add(item);
        else unanswered.push(item);
        out.push(item);
      } else if (item.type === "tool_result") {
        const call = answers.get(item);
        if (call) {
          open.delete(call);
          out.push(item);
        } else {
          waiting.push(...this.note(`result:${item.callId}`, `A tool result whose call is not in ${this.cli}'s record`, undefined, item.content));
        }
        if (waiting.length > 0) close();
      } else if (this.added.has(item)) {
        waiting.push(item);
        close();
      } else {
        close();
        out.push(item);
      }
      last = item;
    }
    close();
    return out;
  }

  private unknownWhat(place: string, type: unknown): string {
    return `${this.cli} keeps something here of a kind this app does not know (${place} ${kindName(type)})`;
  }

  private missingResult(call: ToolCallItem): ToolResultItem {
    const what = `This call has no result in ${this.cli}'s record: it was stopped, or its result was not kept`;
    // An insert's own call is counted with the insert.
    const content = this.added.has(call) ? [{ type: "text" as const, text: `${movedMark(this.cli)} ${what}.` }] : this.part("note", `call:${call.id}`, what);
    return { type: "tool_result", callId: call.id, content };
  }
}

/** Which calls have a result after them, and which call each result answers (the latest of its id not answered yet). */
function pairedCalls(items: SessionSnapshotItem[]): { answered: Set<ToolCallItem>; answers: Map<ToolResultItem, ToolCallItem> } {
  const answered = new Set<ToolCallItem>();
  const answers = new Map<ToolResultItem, ToolCallItem>();
  const latest = new Map<string, ToolCallItem>();
  for (const item of items) {
    if (item.type === "tool_call") latest.set(item.id, item);
    if (item.type !== "tool_result") continue;
    const call = latest.get(item.callId);
    if (!call || answered.has(call)) continue;
    answered.add(call);
    answers.set(item, call);
  }
  return { answered, answers };
}
