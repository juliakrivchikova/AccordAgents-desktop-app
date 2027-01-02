import type { ArtifactReadResult, ArtifactResult, PublishPaperRequest } from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { artifactMemberLabel, artifactReference } from "../../../shared/artifacts";
import { ALLOWED_CHANGE_NOTE } from "../../../shared/lockedChange";
import { joinedNotes, unsentDecisions } from "../../../shared/paperStatus";
import type { ArtifactRecord, ArtifactStore } from "../artifactStore";
import { archivedMutationError, artifactEvent, requireContributor } from "./artifactRules";
import { concerned, keptFrom } from "./paperGate";
import { asVersion, isAsRead, type PaperAt, withState, withText } from "./paperMoves";
import { fail, invalid } from "./results";
import { normalizeNote } from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** Makes the Draft of a paper its next version: an act of its own, by a member who writes it or by the User. */
export class PaperPublishing {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups" | "artifactMutations" | "artifactReads" | "paperGate">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  async publishDraft(actorRaw: string, request: PublishPaperRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const { artifactLookups, artifactMutations, artifactReads, paperGate } = this.artifacts;
    return artifactMutations.withMutation(request.conversationId, async () => {
      const context = await artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) return context;
      const { actor } = context.value;
      const resolved = await artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) return resolved;
      const record = resolved.value;
      const refused = requireContributor(record, actor, "publish") ?? archivedMutationError(record, "publishing it");
      if (refused) return fail(refused);
      const at = record.lifecycle === "published" ? await artifactLookups.paperNow(record) : undefined;
      if (!at) return invalid(`"${record.name}" has no Draft yet: write one from the proposals first.`);
      const read = (): Promise<ArtifactResult<ArtifactReadResult>> => artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
      const { change, head } = at.record.paper;
      // Said of the change that waits for her: it comes out once she accepts it.
      if (change?.by === actor && head === "draft") return change.publish ? read() : this.publishChange(at, actor, normalizeNote(request.note), read);
      const held = await paperGate.refusal(record, actor);
      if (held) return fail(held);
      // Said again, when the first answer was lost.
      if (head === "published") return request.versionEventId === at.head.versionEventId ? read() : invalid(`"${record.name}" has no Draft: v${record.headVersion} is published, and nothing was changed since.`);
      if (!isAsRead(at, String(request.versionEventId))) return artifactLookups.staleVersionError(record, record.headVersion, `The Draft of "${record.name}" was changed since you read it, so it was not published. Read it again first.`);
      const kept = keptFrom(at, actor);
      if (kept) return invalid(`"${record.name}" was not published: ${kept}.`);
      if (actor === ARTIFACT_USER_MEMBER && unsentDecisions(record.decisions).length > 0) return invalid(`Send your answers in "${record.name}" with it: the version would hold answers nobody was told of.`);
      const now = artifactMutations.now();
      const next = await this.asNext(at, actor, normalizeNote(request.note), now);
      const stored = await artifactMutations.store(next, {
        event: publishedEvent(next.record, actor, now),
        ...(actor === ARTIFACT_USER_MEMBER ? { tell: concerned(record).map((to) => ({ kind: "published" as const, to, version: next.record.headVersion })) } : {})
      });
      return stored ? read() : artifactLookups.staleVersionError(record, record.headVersion);
    });
  }

  private async publishChange(at: PaperAt, actor: string, note: string | undefined, read: () => Promise<ArtifactResult<ArtifactReadResult>>): Promise<ArtifactResult<ArtifactReadResult>> {
    const change = at.record.paper.change!;
    const text = await this.deps.store.getRevision(at.record.id, change.to);
    if (!text) return invalid("The change that waits for User could not be read.");
    const kept = keptFrom(withState(withText(at, { content: text.content, author: change.by, note: change.note }, change.at), { change: undefined }), actor);
    if (kept) return invalid(`"${at.record.name}" will not be published with your change: ${kept}.`);
    await this.artifacts.artifactMutations.store(withState(at, { change: { ...change, publish: true, ...(note ? { versionNote: note } : {}) } }));
    return read();
  }

  /** The Draft as the next version, as what its edits said of themselves or `note` has it. */
  asNext(at: PaperAt, by: string, note: string | undefined, now: string): Promise<PaperAt> {
    return asNextVersion(this.deps.store, at, by, now, undefined, note);
  }
}

/** The Draft as the next version. What the version is: `note`, said with the publishing, alone; else what the edits of the Draft said of themselves; `otherwise`, when they said nothing. */
export async function asNextVersion(store: Pick<ArtifactStore, "notesOfDraft">, at: PaperAt, by: string, now: string, otherwise?: string, note?: string): Promise<PaperAt> {
  const { record, head, inForce, revisions } = at;
  const saved = revisions.length ? revisions[0]!.baseVersionEventId : head.versionEventId;
  const before = saved && !note ? await store.notesOfDraft(record.id, saved, inForce?.revision.versionEventId) : [];
  const notes = [...before, ...revisions.flatMap((revision) => revision.note ?? [])];
  const said = note ?? normalizeNote(joinedNotes(notes.filter((one) => one !== ALLOWED_CHANGE_NOTE))) ?? otherwise ?? notes[0];
  return asVersion(at, { by, at: now, ...(said ? { note: said } : {}) });
}

/** The note of a version that came out of a Draft. */
export const publishedEvent = (record: ArtifactRecord, actor: string, now: string): ReturnType<typeof artifactEvent> => artifactEvent(record, actor, "published",
  `${artifactMemberLabel(actor)} published ${artifactReference(record.id, record.name)} · v${record.headVersion}${record.paper?.published?.note ? ` — ${record.paper.published.note}` : ""}`, now);
