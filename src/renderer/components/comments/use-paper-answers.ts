import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { artifactAddressee, normalizeArtifactMember } from "../../../shared/artifacts";
import { presentRecipient } from "../../../shared/chatComments";
import { answerWords } from "../../../shared/decisionCards";
import { answersToSend, sendsAndSigns, unsentDecisions } from "../../../shared/paperStatus";
import type { ArtifactSummary, ChatComment, DecisionComment, DecisionPlace, PaperSent, PublishedArtifactReadResult } from "../../../shared/types";

/** A paper with answers of hers that are not sent, and the version she signed last. */
interface AnsweredPaper {
  detail: PublishedArtifactReadResult;
  signed?: PublishedArtifactReadResult;
}

type Answered = ReadonlyMap<string, AnsweredPaper>;

const NONE: Answered = new Map();

/** The same for one question of one paper, however often she changes her mind. */
export const answerId = ({ artifactId, decisionId }: Pick<DecisionPlace, "artifactId" | "decisionId">): string => `answer ${artifactId} ${decisionId}`;

async function published(request: { conversationId: string; artifactId: string; version?: number }): Promise<PublishedArtifactReadResult | undefined> {
  const result = await window.consensus.readArtifact(request).catch(() => undefined);
  return result?.ok && result.value.lifecycle === "published" ? result.value : undefined;
}

async function withSigned(detail: PublishedArtifactReadResult, before: AnsweredPaper | undefined): Promise<AnsweredPaper> {
  const { id: artifactId, conversationId, paper } = detail.summary;
  const { signable, signedByUser } = paper!;
  if (!signable || !signedByUser) return { detail };
  const signed = before?.signed?.version.versionEventId === signedByUser.versionEventId ? before.signed : await published({ conversationId, artifactId, version: signedByUser.version });
  return { detail, ...(signed ? { signed } : {}) };
}

/** Her answers that wait in the chat's papers themselves (PaperSummary), shown with her comments that wait with the chat. */
export interface PaperAnswers {
  waiting: readonly DecisionComment[];
  /** Whether the paper keeps them: on a server of before that they wait with the chat. */
  keeps: (artifactId: string) => boolean;
  /** Puts an answer into its paper, or (none) takes it back to what she sent last: what waits then. */
  answer: (place: DecisionPlace, text: string | undefined) => Promise<readonly DecisionComment[]>;
  /** The papers her button signs as it sends, with this of hers beside the answers; `only`: where it sends what is on one of them. */
  signs: (comments: readonly ChatComment[], only?: string) => PaperSent[];
  /** They went out: the papers are read again. */
  sent: () => void;
}

export function usePaperAnswers(conversationId: string, papers: readonly ArtifactSummary[], members: readonly { id: string; handle: string; roleConfigId?: string }[]): PaperAnswers {
  const [kept, setKept] = useState<{ of: string; papers: Answered }>({ of: conversationId, papers: NONE });
  const answered = kept.of === conversationId ? kept.papers : NONE;
  const now = useRef(answered);
  now.current = answered;
  const shown = useRef(conversationId);
  shown.current = conversationId;
  /** What was read before the last thing known of a paper is older than it. */
  const counted = useRef(0);
  const last = useRef(new Map<string, number>());

  const keep = useCallback(async (detail: PublishedArtifactReadResult, number: number): Promise<void> => {
    const { id } = detail.summary;
    if (number < (last.current.get(id) ?? 0)) return;
    last.current.set(id, number);
    // An archived one is not sent, nor changed, until it is brought back.
    const waits = !detail.summary.archivedAt && unsentDecisions(detail.decisions).length > 0;
    const paper = waits && detail.summary.paper ? await withSigned(detail, now.current.get(id)) : undefined;
    if (shown.current !== detail.summary.conversationId || last.current.get(id) !== number) return;
    setKept((current) => {
      const next = new Map(current.of === shown.current ? current.papers : NONE);
      if (paper) next.set(id, paper);
      else if (!next.delete(id)) return current;
      return { of: shown.current, papers: next };
    });
  }, []);

  const read = useCallback((artifactId: string): void => {
    const number = ++counted.current;
    void published({ conversationId, artifactId }).then((detail) => detail && keep(detail, number));
  }, [conversationId, keep]);
  useEffect(() => {
    for (const { id, paper, archivedAt } of papers) if ((paper?.unsentAnswers && !archivedAt) || now.current.has(id)) read(id);
  }, [papers, read]);

  const waitingIn = useCallback(({ summary, version, decisions, locks }: PublishedArtifactReadResult): DecisionComment[] => {
    const to = (asker: string | undefined): string | undefined => {
      const handle = asker ?? artifactAddressee(summary);
      return presentRecipient(members, members.find((member) => normalizeArtifactMember(member.handle) === handle)?.id)?.id;
    };
    return answersToSend({ artifactId: summary.id, name: summary.name, version: version.version, draft: version.draft, content: version.content, decisions, locks }, to, () => "")
      .map((comment) => ({ ...comment, id: answerId(comment.place) }));
  }, [members]);

  const withStatus = useMemo(() => new Set(papers.flatMap(({ id, paper }) => (paper ? [id] : []))), [papers]);
  const keeps = useCallback((artifactId: string) => withStatus.has(artifactId), [withStatus]);

  const answer = useCallback<PaperAnswers["answer"]>(async (place, text) => {
    const { artifactId, decisionId, question } = place;
    const result = await window.consensus.answerPaperDecision({ conversationId, artifactId, decisionId, question, answer: text === undefined ? null : answerWords({ place, text }) });
    if (!result.ok) throw new Error(result.error.message);
    const { value } = result;
    if (value.lifecycle !== "published") return [];
    await keep(value, ++counted.current);
    return waitingIn(value);
  }, [conversationId, keep, waitingIn]);

  return useMemo(() => ({
    waiting: [...answered.values()].flatMap(({ detail }) => waitingIn(detail)),
    keeps,
    answer,
    sent: () => now.current.forEach((_paper, id) => read(id)),
    signs: (comments, only) => {
      const sent = [...answered.values()].filter(({ detail }) => only === undefined || detail.summary.id === only).map(({ detail, signed }) => ({
        artifactId: detail.summary.id, versionEventId: detail.version.versionEventId,
        signs: sendsAndSigns({
          content: detail.version.content, decisions: detail.decisions, locks: detail.locks, files: detail.files, change: detail.summary.paper?.change, signable: Boolean(detail.summary.paper?.signable)
        }, signed && { content: signed.version.content, files: signed.files }, comments)
      }));
      // One button sends it all: it says that it signs only when that is so of every paper it sends.
      return sent.every(({ signs }) => signs) ? sent.map(({ artifactId, versionEventId }) => ({ artifactId, versionEventId, sign: true })) : [];
    }
  }), [answered, keeps, answer, read, waitingIn]);
}
