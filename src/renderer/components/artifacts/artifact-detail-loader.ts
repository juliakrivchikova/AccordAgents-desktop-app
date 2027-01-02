import type { AppBridge, ArtifactDecision, ArtifactDraftView, ArtifactError, ArtifactReadResult } from "../../../shared/types";
import type { OpenedArtifact } from "./artifact-changes";
import { comparedText, isNewestOpened, type PaperTextId } from "./paper-memory";

interface ArtifactDetailLoadCallbacks {
  onReadError: (error: ArtifactError) => void;
  onDetail: (detail: OpenedArtifact) => void;
  onDrafts: (drafts: ArtifactDraftView[], error?: ArtifactError) => void;
}

type ReadBridge = Pick<AppBridge, "readArtifact" | "listArtifactDrafts" | "readArtifactDraft">;

/** A text of a paper, and what the User answered in it where that is known. */
export interface ReadText {
  content: string;
  decisions?: readonly ArtifactDecision[];
}

/** One text of a paper; none when it is gone. */
export async function readPaperText(bridge: Pick<AppBridge, "readArtifact" | "readArtifactDraft">, paper: { conversationId: string; artifactId: string }, id: PaperTextId): Promise<ReadText | undefined> {
  const [kind, name] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  if (kind === "proposal") {
    const draft = await bridge.readArtifactDraft({ ...paper, draftId: name }).catch(() => undefined);
    return draft?.ok ? { content: draft.value.content } : undefined;
  }
  const read = await bridge.readArtifact({ ...paper, ...(kind === "version" ? { version: Number(name) } : { versionEventId: name }) }).catch(() => undefined);
  return read?.ok && read.value.lifecycle === "published" ? { content: read.value.version.content, decisions: read.value.decisions } : undefined;
}

/** The text what is new in the newest one is marked against. */
async function readBefore(bridge: ReadBridge, detail: ArtifactReadResult): Promise<OpenedArtifact["read"]> {
  if (detail.lifecycle !== "published" || !isNewestOpened(detail)) return undefined;
  const { summary: { id: artifactId, conversationId, paper }, version: { version: current } } = detail;
  const compared = comparedText(detail);
  if (!compared) return undefined;
  if (compared === `version:${current}`) return { id: compared, content: detail.version.content, decisions: detail.decisions };
  // Without it (damaged around the app, a Draft as it was long ago) the one in force or the one just before: the line she picks another in stays.
  const others = [paper?.inForce?.version, current - 1].flatMap((version): PaperTextId[] => (version && version < current ? [`version:${version}`] : []));
  for (const id of new Set([compared, ...others])) {
    const text = await readPaperText(bridge, { conversationId, artifactId }, id);
    if (text) return { id, ...text };
  }
  return undefined;
}

export async function loadArtifactDetail(options: {
  bridge: ReadBridge;
  conversationId: string;
  artifactId: string;
  version?: number;
  isCurrent: () => boolean;
  /** What is on screen stays there instead of this, the newest text. */
  staysFor?: (newest: ArtifactReadResult) => boolean;
  callbacks: ArtifactDetailLoadCallbacks;
}): Promise<ArtifactReadResult | undefined> {
  const result = await options.bridge.readArtifact({
    conversationId: options.conversationId,
    artifactId: options.artifactId,
    version: options.version,
    includeHistory: true
  });
  if (!options.isCurrent()) return undefined;
  if (!result.ok) {
    options.callbacks.onReadError(result.error);
    return undefined;
  }
  if (options.version === undefined && options.staysFor?.(result.value)) return undefined;
  const read = await readBefore(options.bridge, result.value);
  if (!options.isCurrent()) return undefined;
  options.callbacks.onDetail(read ? { ...result.value, read } : result.value);
  if (result.value.lifecycle === "collecting_drafts") {
    options.callbacks.onDrafts(result.value.drafts);
    return result.value;
  }
  // A paper with a status takes proposals to any version of it.
  const hasDraftCollection = result.value.summary.paper !== undefined || (result.value.sources?.length ?? 0) > 0
    || result.value.summary.requiredDraftCount > 0
    || result.value.summary.submittedDraftCount > 0;
  if (!hasDraftCollection) {
    // Ordinary published artifacts never had a draft collection. Keep their
    // existing UI and avoid an irrelevant draft-list IPC call. Summary counts
    // keep the archive reachable while viewing revisions after v1.
    options.callbacks.onDrafts([]);
    return result.value;
  }
  const draftResult = await options.bridge.listArtifactDrafts({
    conversationId: options.conversationId,
    artifactId: options.artifactId
  });
  if (!options.isCurrent()) return undefined;
  options.callbacks.onDrafts(draftResult.ok ? draftResult.value : [], draftResult.ok ? undefined : draftResult.error);
  return result.value;
}
