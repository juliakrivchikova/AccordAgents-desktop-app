import { useContext } from "react";

import { decisionsNeeded } from "../../../shared/artifacts";
import { publishBlockers } from "../../../shared/paperStatus";
import type { ArtifactReadResult, ArtifactResult, PublishedArtifactReadResult } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { ChatCommentsContext } from "../comments/chat-comments-context";

/** What keeps the Draft on screen from being published, a line for each kind. */
export function publishProblems({ version: { content }, decisions, locks, files, summary: { paper } }: PublishedArtifactReadResult): string[] {
  const blockers = publishBlockers({ content, decisions, locks, files, change: paper?.change }, "user");
  // A change of locked text is asked as a question is, and counted with them everywhere.
  const open = blockers.filter(({ kind }) => kind === "question" || kind === "locked-text").length;
  return [
    ...(open ? [t(decisionsNeeded(open))] : []),
    ...blockers.flatMap((blocker) => (blocker.kind === "picture" ? [t("Missing picture: {name}", { name: blocker.name })]
      : blocker.kind === "change" ? [t("Accept or decline the change first")] : []))
  ];
}

interface PaperActsArgs {
  conversationId: string;
  detail: ArtifactReadResult | undefined;
  /** A Draft is on screen as it is read. */
  isDraftRead: boolean;
  run: <T>(action: () => Promise<ArtifactResult<T>>) => Promise<T | undefined>;
  attempt: <T>(action: () => Promise<ArtifactResult<T>>) => Promise<ArtifactResult<T>>;
  /** Reads what is on screen again. */
  reload: () => Promise<unknown>;
}

/** What the User does to where a paper stands. */
export interface PaperActs {
  /** Absent where no Draft is on screen. `problems`: it cannot be published yet. */
  publish?: { problems: string[]; act: () => void };
  setSignable?: (signable: boolean) => Promise<unknown>;
}

export function usePaperActs({ conversationId, detail, isDraftRead, run, attempt, reload }: PaperActsArgs): PaperActs {
  useLocale();
  const chat = useContext(ChatCommentsContext);
  if (!detail?.summary.paper || detail.summary.archivedAt) return {};
  const { id: artifactId } = detail.summary;
  const publish = async ({ version: { versionEventId } }: PublishedArtifactReadResult): Promise<void> => {
    const hasUnsent = chat?.waiting.some(({ place }) => "artifactId" in place && place.artifactId === artifactId);
    await run<unknown>(async () => {
      if (!hasUnsent) return window.consensus.publishPaper({ conversationId, artifactId, versionEventId });
      // What she has not sent of this paper goes to its member with it, in the one commit.
      const isSent = await chat!.send({ paper: artifactId, papers: [{ artifactId, versionEventId }] });
      return isSent ? { ok: true, value: undefined } : { ok: false, error: { code: "not_confirmed", message: "" } };
    });
    await reload();
  };
  return {
    ...(isDraftRead && detail.lifecycle === "published" ? { publish: { problems: publishProblems(detail), act: () => void publish(detail) } } : {}),
    setSignable: async (signable) => {
      await attempt(() => window.consensus.setPaperSignable({ conversationId, artifactId, signable }));
      await reload();
    }
  };
}
