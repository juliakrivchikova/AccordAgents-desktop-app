import { withEdits } from "../../shared/paperEdits";
import type { ArtifactResult, PaperEdit } from "../../shared/types";
import type { ArtifactOperations } from "./artifactClient";

const invalid = (message: string): ArtifactResult<never> => ({ ok: false, error: { code: "invalid_request", message } });

/** A number of a call, which members also send as text; NaN when it is none. */
export function artifactToolNumber(value: unknown): number {
  if (typeof value === "number") return value;
  return typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
}

/** The pieces a call gives, or none when they are not such a list. */
function editsIn(value: unknown): PaperEdit[] | undefined {
  const isEdit = (edit: unknown): edit is PaperEdit => {
    const { oldText, newText } = (edit ?? {}) as Partial<PaperEdit>;
    return typeof oldText === "string" && typeof newText === "string";
  };
  return Array.isArray(value) && value.length > 0 && value.every(isEdit) ? value : undefined;
}

/**
 * A member's revision with its text whole. What it gives in pieces is put
 * into the text it read as this device's copy has it, and goes on with that
 * text's identity: the rules refuse it as any other revision when the paper
 * moved on, and a server of an older program takes it too. A Draft is named
 * by its identity alone: nobody is told its number.
 */
export async function wholeRevision(artifacts: Pick<ArtifactOperations, "read">, member: string, conversationId: string, request: unknown): Promise<ArtifactResult<unknown>> {
  const { edits: pieces, ...args } = (request ?? {}) as Record<string, unknown>;
  const named = (key: string): string | undefined => (typeof args[key] === "string" && args[key].trim() ? args[key] : undefined);
  const [base, paper] = [named("baseVersionEventId"), { conversationId, artifactId: named("artifactId"), name: named("name") }];
  const isNumbered = args.baseVersion !== undefined && args.baseVersion !== null;
  if (pieces === undefined && (isNumbered || base === undefined)) return { ok: true, value: request };
  if (pieces !== undefined && args.content !== undefined) return invalid("Pass edits (the pieces that change) or content (the complete new text), not both.");
  const edits = editsIn(pieces);
  if (pieces !== undefined && !edits) return invalid("edits is a list of pieces, each with oldText (what stands in the text now) and newText (what comes in its place).");
  const baseVersion = isNumbered ? artifactToolNumber(args.baseVersion) : undefined;
  if (baseVersion === undefined ? base === undefined : Number.isNaN(baseVersion)) return invalid("Name the text your edits are based on: baseVersionEventId, the versionEventId of the text you read.");
  const read = await artifacts.read(member, { ...paper, ...(base === undefined ? { version: baseVersion } : { versionEventId: base }) });
  if (!read.ok) {
    if (base === undefined || read.error.code !== "not_found") return read;
    const now = await artifacts.read(member, paper);
    return now.ok ? stale(`"${now.value.summary.name}" was changed since you read it, and that text is not kept any more.`, now.value.summary.headVersion) : read;
  }
  if (read.value.lifecycle !== "published") return invalid("Write the first text of this paper with content: there is nothing to edit yet.");
  const { content, version, versionEventId, contentHash, draft } = read.value.version;
  if ((baseVersion ?? version) !== version || (named("baseContentHash") ?? contentHash) !== contentHash) return stale(`${draft ? "The Draft" : `Version ${version}`} is not the text you read.`, read.value.summary.headVersion);
  const changed = edits ? withEdits(content, edits) : { content: args.content };
  if ("problem" in changed) return invalid(`Nothing was saved. These pieces could not be replaced in ${draft ? "the Draft" : `version ${version}`}:\n${changed.problem}`);
  return { ok: true, value: { ...args, baseVersion: version, baseVersionEventId: versionEventId, baseContentHash: contentHash, content: changed.content } };
}

const stale = (message: string, currentVersion: number): ArtifactResult<never> =>
  ({ ok: false, error: { code: "stale_version", message: `${message} Nothing was saved. Read the paper again and redo your edits on it.`, currentVersion } });

/** Publishes the Draft the member read, or, named by the paper alone, as it stands now. */
export async function draftToPublish(
  artifacts: Pick<ArtifactOperations, "publishDraft" | "read">, member: string, paper: { conversationId: string; artifactId?: string; name?: string }, args: Record<string, unknown>
): Promise<ArtifactResult<unknown>> {
  const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
  let versionEventId = text(args.versionEventId);
  if (!versionEventId) {
    const read = await artifacts.read(member, paper);
    if (!read.ok) return read;
    if (read.value.lifecycle !== "published") return invalid(`"${read.value.summary.name}" has no Draft yet: write one from the proposals with app_paper_revise first.`);
    versionEventId = read.value.version.versionEventId;
  }
  return artifacts.publishDraft(member, { ...paper, versionEventId, ...(text(args.note) ? { note: text(args.note) } : {}) });
}
