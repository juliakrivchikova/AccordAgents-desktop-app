import { asSent, marksNow, paperPrint } from "../../main/services/paperUpdates";
import { papersAnsweredIn } from "../../shared/chatComments";
import { isHubArtifactOpKind, type HubArtifactState, type HubFeedEntry, type HubOpEffect, type HubPaperBody, type HubPaperUpdate } from "../../shared/hubOps";
import { jsonDelta } from "../../shared/jsonDelta";
import type { HubOpsDependencies } from "./dependencies";
import type { HubOpsModules } from "./modules";

/** A page that names more papers, or a paper with more versions a device may not have: it reads them itself. */
const PAPERS_ON_A_PAGE = 5;
const BODIES_IN_AN_UPDATE = 5;
/** Kept in memory: the papers as devices were told of them last, and the last updates. */
const PAPERS_KEPT = 20;
const UPDATES_KEPT = 50;

const papersIn = (effect: HubOpEffect): string[] => {
  if (effect.kind === "message.create") return papersAnsweredIn(effect.message);
  if (effect.kind === "artifact.import") return effect.artifactIds;
  return "artifactId" in effect && isHubArtifactOpKind(effect.kind) ? [effect.artifactId] : [];
};

function keep<T>(map: Map<string, T>, key: string, value: T, most: number): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= most) return;
    map.delete(oldest);
  }
}

/**
 * What changed in a paper, sent with the very word that it changed: a device
 * that holds the paper as it was before has the new text with it, without
 * asking for the whole paper and then for the text, a round trip each. One
 * that holds another copy reads the paper itself, as every device did before.
 */
export class PaperUpdates {
  private readonly told = new Map<string, { print: string; state: HubArtifactState }>();
  private readonly updates = new Map<string, Promise<HubPaperUpdate | undefined>>();

  constructor(
    private readonly ops: Pick<HubOpsModules, "operations">,
    private readonly deps: Pick<HubOpsDependencies, "artifacts" | "log">
  ) {}

  /** The papers a page of the feed names. */
  async of(entries: readonly HubFeedEntry[]): Promise<HubPaperUpdate[]> {
    const places = new Map(entries.flatMap(({ seq, effect }) => papersIn(effect).map((artifactId) => [artifactId, seq] as const)));
    if (places.size > PAPERS_ON_A_PAGE) return [];
    const updates = await Promise.all([...places].map(([artifactId, seq]) => this.at(artifactId, seq)));
    return updates.flatMap((update) => update ?? []);
  }

  /** A device has this paper, as it was just read. */
  read(state: HubArtifactState): void {
    if (this.told.has(state.record.id)) return;
    const sent = asSent(state);
    keep(this.told, state.record.id, { print: paperPrint(sent), state: sent }, PAPERS_KEPT);
  }

  /** The same for every device that reads the feed to that place. */
  private at(artifactId: string, seq: number): Promise<HubPaperUpdate | undefined> {
    const key = `${artifactId} ${seq}`;
    const known = this.updates.get(key);
    if (known) return known;
    const made = this.ops.operations.betweenOperations(() => this.make(artifactId)).catch((error: unknown) => {
      this.deps.log("hub.paper.update-failed", { artifactId, message: error instanceof Error ? error.message : String(error) });
      return undefined;
    });
    keep(this.updates, key, made, UPDATES_KEPT);
    return made;
  }

  private async make(artifactId: string): Promise<HubPaperUpdate | undefined> {
    const read = await this.deps.artifacts.state(artifactId);
    if (!read) return undefined;
    const state = asSent(read);
    const before = this.told.get(artifactId);
    const to = paperPrint(state);
    const held = new Map(before?.state.revisions.map((revision) => [revision.versionEventId, JSON.stringify(revision)]));
    const bodies: HubPaperBody[] = [];
    // The texts of this update, the earlier first: the next one is made from it.
    const told = new Map<string, string>();
    for (const meta of state.revisions.filter((revision) => held.get(revision.versionEventId) !== JSON.stringify(revision)).slice(-BODIES_IN_AN_UPDATE)) {
      const { versionEventId, baseVersionEventId } = meta;
      const revision = await this.deps.artifacts.revision(artifactId, versionEventId);
      if (!revision || revision.marksHash !== meta.marksHash) continue;
      const of = [versionEventId, baseVersionEventId].find((id) => id !== undefined && (held.has(id) || told.has(id)));
      const base = of === undefined ? "" : of === versionEventId ? revision.content : told.get(of) ?? (await this.deps.artifacts.revision(artifactId, of))?.content;
      if (base === undefined) continue;
      told.set(versionEventId, revision.content);
      bodies.push({ versionEventId, ...(of === undefined ? {} : { of }), content: jsonDelta(base, revision.content),
        ...(revision.marks ? { marks: jsonDelta(before ? marksNow(before.state) : {}, revision.marks) } : {}) });
    }
    keep(this.told, artifactId, { print: to, state }, PAPERS_KEPT);
    return { artifactId, ...(before ? { from: before.print } : {}), to, state: jsonDelta(before?.state ?? {}, state), bodies };
  }
}
