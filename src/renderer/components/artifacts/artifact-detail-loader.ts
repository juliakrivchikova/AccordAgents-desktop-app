import type { AppBridge, ArtifactDraftView, ArtifactError, ArtifactReadResult, ArtifactVersionContent } from "../../../shared/types";
import { markArtifactSeen, seenArtifactVersion, type OpenedArtifact } from "./artifact-changes";

interface ArtifactDetailLoadCallbacks {
  onReadError: (error: ArtifactError) => void;
  onDetail: (detail: OpenedArtifact) => void;
  onDrafts: (drafts: ArtifactDraftView[], error?: ArtifactError) => void;
}

type ReadBridge = Pick<AppBridge, "readArtifact" | "listArtifactDrafts">;

/** The version the User had on screen before the current one: what is new
 *  since then is marked. The first one she opens is read as it is. */
async function readBefore(bridge: ReadBridge, detail: ArtifactReadResult): Promise<ArtifactVersionContent | undefined> {
  const { id, conversationId, headVersion } = detail.summary;
  if (detail.lifecycle !== "published" || detail.version.version !== headVersion) return undefined;
  const seen = seenArtifactVersion(id, headVersion);
  if (seen === undefined || seen >= headVersion) {
    markArtifactSeen(id, headVersion);
    return undefined;
  }
  // Without it (damaged around the app) the one just before the current: the line she picks another version in stays.
  for (const version of new Set([seen, headVersion - 1])) {
    const before = await bridge.readArtifact({ conversationId, artifactId: id, version }).catch(() => undefined);
    if (before?.ok && before.value.lifecycle === "published") return before.value.version;
  }
  return undefined;
}

export async function loadArtifactDetail(options: {
  bridge: ReadBridge;
  conversationId: string;
  artifactId: string;
  version?: number;
  isCurrent: () => boolean;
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
  const read = await readBefore(options.bridge, result.value);
  if (!options.isCurrent()) return undefined;
  options.callbacks.onDetail(read ? { ...result.value, read } : result.value);
  if (result.value.lifecycle === "collecting_drafts") {
    options.callbacks.onDrafts(result.value.drafts);
    return result.value;
  }
  const hasDraftCollection = (result.value.sources?.length ?? 0) > 0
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
