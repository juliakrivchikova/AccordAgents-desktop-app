import type {
  AddArtifactFileRequest, AddedArtifactFile, ArtifactFile, ArtifactReadResult, ArtifactReferenceRequest, ArtifactResult, RemoveArtifactFileRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { CHAT_FILE_MAX_BYTES } from "../../../shared/chatAttachments";
import { freeFileName, isArtifactFile, PAPER_FILES_MAX, withPicturesOf } from "../../../shared/paperFiles";
import type { ArtifactRecord } from "../artifactStore";
import { archivedMutationError, requireContributor } from "./artifactRules";
import { fail, invalid, ok } from "./results";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** The files of a paper: beside its versions, so a file that comes or goes changes no text and no signature. */
export class ArtifactFiles {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups" | "artifactMutations" | "artifactReads">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  add(actorRaw: string, request: AddArtifactFileRequest): Promise<ArtifactResult<AddedArtifactFile>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const resolved = await this.resolved(actorRaw, request, "adding files to it");
      if (!resolved.ok) return resolved;
      const { record, actor } = resolved.value;
      const { files = [] } = record;
      const file = { ...request.file, addedBy: actor, inText: undefined };
      if (!isArtifactFile(file)) return invalid("The file is not valid.");
      if (file.sizeBytes > CHAT_FILE_MAX_BYTES) return invalid(`A file of a paper holds up to ${CHAT_FILE_MAX_BYTES / (1024 * 1024)} MB.`);
      // The same file added again (an answer that was lost, a second try) is the one that is there.
      const ownName = freeFileName(file.filename, []);
      const same = files.find((one) => one.id === file.id || (one.filename === ownName && one.sizeBytes === file.sizeBytes && one.hubBlob?.blobHash === file.hubBlob?.blobHash));
      if (same) return ok({ artifactId: record.id, file: same });
      if (files.length >= PAPER_FILES_MAX) return invalid(`"${record.name}" holds ${PAPER_FILES_MAX} files already. Nothing was added.`);
      const { inText: _none, ...rest } = file;
      const named: ArtifactFile = { ...rest, filename: freeFileName(file.filename, files) };
      const head = await this.deps.store.getVersion(record.id, record.headVersion);
      const kept = withPicturesOf(head?.content ?? "", [...files, named]);
      await this.keep(record, kept);
      return ok({ artifactId: record.id, file: kept.at(-1)! });
    });
  }

  /** Only the User takes a file away; one that stands in a version's text stays with it. */
  remove(actorRaw: string, request: RemoveArtifactFileRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const resolved = await this.resolved(actorRaw, request, "removing its files");
      if (!resolved.ok) return resolved;
      const { record, actor } = resolved.value;
      if (actor !== ARTIFACT_USER_MEMBER) return fail({ code: "access_denied", message: "Only the User removes a paper's files." });
      const file = record.files?.find(({ id }) => id === request.fileId);
      if (file?.inText) return invalid(`"${file.filename}" stands in the text of the paper: a version that shows it keeps it.`);
      if (file) await this.keep(record, record.files!.filter((one) => one !== file));
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }

  private async keep(record: ArtifactRecord, files: ArtifactFile[]): Promise<void> {
    const { artifactMutations } = this.artifacts;
    await artifactMutations.commit({ conversationId: record.conversationId, artifactId: record.id }, "1",
      (sql) => this.deps.store.updateFiles(record.id, files, artifactMutations.now(), sql));
    artifactMutations.notifyChanged(record.conversationId);
  }

  private async resolved(actorRaw: string, request: ArtifactReferenceRequest, action: string): Promise<ArtifactResult<{ record: ArtifactRecord; actor: string }>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
    if (!context.ok) return context;
    const { actor } = context.value;
    const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
    if (!resolved.ok) return resolved;
    const record = resolved.value;
    const refusal = requireContributor(record, actor, "add files to") ?? archivedMutationError(record, action);
    if (refusal) return fail(refusal);
    return record.lifecycle === "published" ? ok({ record, actor }) : invalid(`Publish "${record.name}" first: a paper that is still collecting drafts holds no files.`);
  }
}
