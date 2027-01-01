import { type ArtifactError, ARTIFACT_USER_MEMBER, type PaperBlocker, type PaperNews, type PaperSignRequest } from "../../../shared/types";
import { artifactMemberLabel, normalizeArtifactMember } from "../../../shared/artifacts";
import { publishBlockers } from "../../../shared/paperStatus";
import type { ArtifactRecord } from "../artifactStore";
import type { ArtifactServiceDeps } from "./dependencies";
import { isDraftNow, type PaperAt } from "./paperMoves";

const LATER = "The app writes to you as soon as she is done: then read the paper again and make your change. Until then go on with your other work.";

/** What keeps a member from changing or publishing a paper while the User is at it. */
export class PaperGate {
  constructor(private readonly deps: Pick<ArtifactServiceDeps, "store" | "viewOf">) {}

  /** Whether a member's change of the Draft waits for her: she has it on a screen. */
  isReading(record: ArtifactRecord): boolean {
    return isDraftNow(record) && this.deps.viewOf?.(record.id) === "reading";
  }

  /** Refuses a member what has to wait for her, and remembers whom to tell once she is done. */
  async refusal(record: ArtifactRecord, actor: string): Promise<ArtifactError | undefined> {
    if (actor === ARTIFACT_USER_MEMBER) return undefined;
    const change = record.paper?.change;
    const why = change ? `User has the Draft of "${record.name}" open and is deciding about ${change.by === actor ? "the change you made" : `a change by ${artifactMemberLabel(change.by)}`}.`
      : this.deps.viewOf?.(record.id) === "editing" ? `User is editing the text of "${record.name}" herself right now.` : undefined;
    if (!why) return undefined;
    // Whose change it is hears what she says to it.
    const refused = record.paper?.refused ?? [];
    if (change?.by !== actor && !refused.includes(actor)) await this.deps.store.setRefused(record.id, [...refused, actor]);
    return { code: "invalid_request", message: `Nothing was saved: ${why} ${LATER}` };
  }
}

/** Those refused meanwhile hear that she is done; `but` hears it another way. */
export const freed = (record: ArtifactRecord, but?: string): PaperNews[] =>
  (record.paper?.refused ?? []).filter((to) => to !== but).map((to) => ({ kind: "free", to }));

/** Whom the User's own acts on a paper concern: its owner, and who else waits for that very act. */
export const concerned = (record: ArtifactRecord, ...others: (string | undefined)[]): string[] =>
  [...new Set([record.owner, ...others].filter((member): member is string => member !== undefined).map(normalizeArtifactMember))].filter((member) => member !== ARTIFACT_USER_MEMBER);

/** She said Not now to a request for her signature: the member that asked hears it. */
export const notNow = ({ by, version, at }: PaperSignRequest): PaperNews[] => [{ kind: "not-now", to: normalizeArtifactMember(by), version, askedAt: at }];

/** What keeps a Draft from being published, as its members are told. */
export const sayBlocker = (blocker: PaperBlocker): string => {
  switch (blocker.kind) {
    case "question": return `User has not answered the question "${blocker.question}"`;
    case "locked-text": return "User has not answered a request to change locked text";
    case "picture": return `the text shows the picture "${blocker.name}", and the paper does not have it`;
    case "change": return "User has not decided about a change of the Draft yet";
    case "unsent-answer": return `User is still choosing: she picked an answer to "${blocker.question}" and has not sent it`;
  }
};

/** What keeps the Draft from being published by this member, in words; nothing, it can be. */
export function keptFrom({ head, record }: PaperAt, actor: string): string | undefined {
  const blockers = publishBlockers({ content: head.content, decisions: record.decisions, locks: record.locks, files: record.files, change: record.paper.change },
    actor === ARTIFACT_USER_MEMBER ? "user" : "member");
  return blockers.length ? blockers.map(sayBlocker).join("; ") : undefined;
}
