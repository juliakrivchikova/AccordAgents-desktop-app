import { allowedWordings } from "../../shared/lockedChange";
import { locksIn } from "../../shared/lockedText";
import { withWordsEdited } from "../../shared/wordsEdit";
import type { ArtifactReadResult, ArtifactResult, PublishedArtifactReadResult, ReviseArtifactRequest, RewordArtifactRequest } from "../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
import type { ArtifactClient } from "./artifactClient";
import { invalid } from "./artifacts/results";

type Answer = Promise<ArtifactResult<ArtifactReadResult>>;

/** Other versions may come first while the User's own is on its way: so often it is made again in the newest one. */
const TRIES = 5;

export interface UserVersionsDeps {
  artifacts(): Pick<ArtifactClient, "read" | "revise" | "refresh">;
  /** Whether it is the User at the computer, who changes text she locked; `refused`: why the system could not ask. */
  confirm(paperName: string): Promise<{ confirmed: boolean; refused?: string }>;
}

/**
 * The versions the User writes in the app's window: a whole text, or words she
 * changed where she reads them. A version that changes text she locked needs
 * her finger, as allowing a member's change of it does; the server takes such
 * a version from this computer alone, and the lock stays on the new text.
 */
export class UserVersions {
  constructor(private readonly deps: UserVersionsDeps) {}

  /** The text as she wrote it whole. */
  async revise({ changesLocked: _, ...request }: ReviseArtifactRequest): Answer {
    const read = await this.read(request);
    const head = read.ok && read.value.lifecycle === "published" ? read.value : undefined;
    // Another text came meanwhile: the server says so, and nothing is asked for it.
    if (!head || !await this.isCurrent(request, head.version) || !this.changesLocked(head, request.content)) return this.deps.artifacts().revise(ARTIFACT_USER_MEMBER, request);
    return await this.refusal(head) ??
      this.deps.artifacts().revise(ARTIFACT_USER_MEMBER, { ...request, artifactId: head.summary.id, baseContentHash: head.version.contentHash, changesLocked: true });
  }

  /** Words she changed: into the version that is the current one by now, where the same words still stand. Asked for her finger once, however often that is tried. */
  async reword({ words, ...at }: RewordArtifactRequest): Answer {
    let isConfirmed = false;
    for (let tried = 1; ; tried += 1) {
      const read = await this.read(at);
      if (!read.ok) return read;
      if (read.value.lifecycle !== "published") return invalid("Publish the paper before changing its text.");
      const { summary: { id: artifactId, name }, version: { version: baseVersion, versionEventId, contentHash, content } } = read.value;
      const made = withWordsEdited(content, words);
      if ("problem" in made) {
        return made.problem === "unwritable" ? invalid("These words can't be written in this place. Change them with Revise.")
          : { ok: false, error: { code: "stale_version", message: "This text has changed in the paper since. What you wrote is kept.", currentVersion: baseVersion } };
      }
      if (made.content === content) return read;
      const changesLocked = this.changesLocked(read.value, made.content);
      if (changesLocked && !isConfirmed) {
        const refused = await this.refusal(read.value);
        if (refused) return refused;
        isConfirmed = true;
      }
      const answer = await this.deps.artifacts().revise(ARTIFACT_USER_MEMBER, {
        conversationId: at.conversationId, artifactId, baseVersion, baseVersionEventId: versionEventId, baseContentHash: contentHash, content: made.content, ...(changesLocked ? { changesLocked } : {})
      });
      if (answer.ok || answer.error.code !== "stale_version") return answer;
      if (tried === TRIES) return invalid("The paper keeps changing, so this was not saved. Try again.");
      await this.deps.artifacts().refresh(at.conversationId, artifactId);
    }
  }

  /** Whether she wrote it on what the paper says now: a Draft beside the version she had open may have begun with the same words. */
  private async isCurrent({ baseVersion, baseVersionEventId, ...at }: ReviseArtifactRequest, now: PublishedArtifactReadResult["version"]): Promise<boolean> {
    if (baseVersionEventId === undefined || baseVersionEventId === now.versionEventId) return baseVersion === now.version;
    const then = await this.deps.artifacts().read(ARTIFACT_USER_MEMBER, { conversationId: at.conversationId, artifactId: at.artifactId, name: at.name, versionEventId: baseVersionEventId });
    return then.ok && then.value.lifecycle === "published" && then.value.version.contentHash === now.contentHash;
  }

  private read({ conversationId, artifactId, name }: Pick<ReviseArtifactRequest, "conversationId" | "artifactId" | "name">): Answer {
    return this.deps.artifacts().read(ARTIFACT_USER_MEMBER, { conversationId, artifactId, name });
  }

  private changesLocked({ version, locks = [], decisions }: PublishedArtifactReadResult, content: string): boolean {
    return locksIn(version.content, locks, content, allowedWordings(locks, decisions)).touched.length > 0;
  }

  private async refusal({ summary: { name } }: ArtifactReadResult): Promise<Awaited<Answer> | undefined> {
    const { confirmed, refused } = await this.deps.confirm(name);
    return confirmed ? undefined : { ok: false, error: { code: "not_confirmed", message: refused ?? "" } };
  }
}
