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
 * into the version it names as this device's copy has it, and goes on with
 * that version's identity: the rules refuse it as any other revision when
 * the paper moved on, and a server of an older program takes it too.
 */
export async function wholeRevision(artifacts: Pick<ArtifactOperations, "read">, member: string, conversationId: string, request: unknown): Promise<ArtifactResult<unknown>> {
  const { edits: pieces, ...args } = (request ?? {}) as Record<string, unknown>;
  if (pieces === undefined) return { ok: true, value: request };
  if (args.content !== undefined) return invalid("Pass edits (the pieces that change) or content (the complete new text), not both.");
  const edits = editsIn(pieces);
  if (!edits) return invalid("edits is a list of pieces, each with oldText (what stands in the text now) and newText (what comes in its place).");
  const baseVersion = artifactToolNumber(args.baseVersion);
  if (Number.isNaN(baseVersion)) return invalid("baseVersion must be the version number your edits are based on.");
  const named = (key: string): string | undefined => (typeof args[key] === "string" ? args[key] : undefined);
  const read = await artifacts.read(member, { conversationId, artifactId: named("artifactId"), name: named("name"), version: baseVersion });
  if (!read.ok) return read;
  if (read.value.lifecycle !== "published") return invalid("Publish the paper before revising published versions.");
  const { content, version, versionEventId, contentHash } = read.value.version;
  if ((named("baseVersionEventId") ?? versionEventId) !== versionEventId || (named("baseContentHash") ?? contentHash) !== contentHash) {
    return { ok: false, error: { code: "stale_version", message: `Version ${version} is not the text you read. Nothing was saved. Read the paper again and redo your edits on it.`, currentVersion: read.value.summary.headVersion } };
  }
  const changed = withEdits(content, edits);
  if ("problem" in changed) return invalid(`Nothing was saved. These pieces could not be replaced in version ${version}:\n${changed.problem}`);
  return { ok: true, value: { ...args, baseVersionEventId: versionEventId, baseContentHash: contentHash, content: changed.content } };
}
