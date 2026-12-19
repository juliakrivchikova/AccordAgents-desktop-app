import { createHash } from "node:crypto";
import type { SessionInsertKind, SessionInsertsSummary, SessionSnapshot } from "../../../../shared/types";

/** Kinds the User counts by name: a skill given again twice is one skill. */
const COUNTED_BY_NAME = new Set<SessionInsertKind>(["skill", "file", "loaded-tool"]);

/**
 * The source CLI's inserts an export met (decisions-for-review.md item 22):
 * what the dialog counts, which go as text not word for word, and a hash of
 * which they were, so a choice made on other inserts is refused.
 */
export class SessionInsertTally {
  private readonly ids: string[] = [];
  private readonly counts = new Map<SessionInsertKind, number>();
  private readonly names = new Map<SessionInsertKind, Set<string>>();
  private readonly approximate = new Set<SessionInsertKind>();

  /** `id` names the insert in the CLI's record (never its content); `exact` = as text it goes word for word. */
  add(kind: SessionInsertKind, id: string, names: readonly string[] | undefined, exact: boolean): void {
    this.ids.push(`${kind}:${id}`);
    if (!exact) this.approximate.add(kind);
    if (COUNTED_BY_NAME.has(kind) && names && names.length > 0) {
      const known = this.names.get(kind) ?? new Set<string>();
      for (const name of names) known.add(name);
      this.names.set(kind, known);
      return;
    }
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
  }

  summary(): SessionInsertsSummary | undefined {
    if (this.ids.length === 0) return undefined;
    const counts: Partial<Record<SessionInsertKind, number>> = {};
    for (const [kind, count] of this.counts) counts[kind] = count;
    for (const [kind, names] of this.names) counts[kind] = (counts[kind] ?? 0) + names.size;
    return {
      counts,
      approximate: [...this.approximate].sort(),
      fingerprint: createHash("sha256").update(this.ids.join("\n")).digest("hex").slice(0, 32)
    };
  }
}

/** A hash of what a snapshot carries (its items, not its source's CLI version): the same session read the same way gives the same hash. */
export function snapshotFingerprint(snapshot: SessionSnapshot): string {
  return createHash("sha256").update(JSON.stringify(snapshot.items)).digest("hex");
}
