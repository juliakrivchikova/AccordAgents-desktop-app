import { useMemo, type ReactNode } from "react";

import { t, useLocale, tOwn } from "@/renderer/lib/i18n";
import type { Conversation, ConversationKind } from "../../../shared/types";
import { labelForKind } from "../../app/conversation-helpers";
import { StatusBadge } from "../primitives";
import { authorForMessage } from "./conversation-display";
import { TimelineLoadMoreRow } from "./timeline-primitives";
import { displayMessageContent } from "./archived-message-display";
import {
  archivedDecisions,
  archivedFindings,
  archivedMessages,
  archivedResults,
  formatArchivedTime
} from "./archived-conversation-data";
import {
  ArchivedDecisionCard,
  ArchivedEntry,
  ArchivedFindingCard,
  ArchivedMeta,
  ArchivedNotes,
  ArchivedText
} from "./archived-conversation-cards";

export interface ArchivedConversationViewProps {
  conversation: Conversation;
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  onLoadOlderMessages: () => void;
}

/** A record of the old review and implementation-plan modes (removed
 *  2026-12-14, the User): read only, everything it stored in one column. It
 *  starts nothing and saves nothing. */
export const ArchivedConversationView = ({
  conversation,
  hasOlderMessages,
  olderMessagesLoading,
  onLoadOlderMessages
}: ArchivedConversationViewProps): JSX.Element => {
  const locale = useLocale();
  const kind = conversation.kind;
  const results = useMemo(() => archivedResults(conversation), [conversation, locale]);
  const decisions = useMemo(() => archivedDecisions(conversation), [conversation, locale]);
  const { findings, unmatchedReviews } = useMemo(() => archivedFindings(conversation), [conversation, locale]);
  const messages = useMemo(() => archivedMessages(conversation, results), [conversation, results]);
  const createdAt = formatArchivedTime(conversation.createdAt);

  return (
    <div className="flex h-full min-h-0 flex-col bg-ui-bg text-ui-text" data-testid="archived-conversation">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-ui-16 font-semibold text-ui-text">{t(labelForKind(kind))}</h2>
            {createdAt && <time className="text-ui-12 text-ui-text-3" dateTime={String(conversation.createdAt)}>{createdAt}</time>}
            <StatusBadge tone="muted">{t("read only")}</StatusBadge>
          </header>

          {results.map((result) => (
            <ArchivedSection key={result.label} title={result.label}>
              <div className="flex flex-col gap-2 rounded-ui-8 border border-ui-border bg-ui-panel p-4">
                {(result.author || result.createdAt) && <ArchivedMeta author={result.author} createdAt={result.createdAt} />}
                <ArchivedText content={result.content} markdown />
              </div>
            </ArchivedSection>
          ))}

          {decisions.length > 0 && (
            <ArchivedSection title={t("Decisions ({count})", { count: decisions.length })}>
              {decisions.map((item) => <ArchivedDecisionCard key={item.id} item={item} />)}
            </ArchivedSection>
          )}

          {findings.length > 0 && (
            <ArchivedSection title={findingsTitle(kind, findings.length)}>
              {findings.map((item, index) => <ArchivedFindingCard key={`${item.id}-${index}`} item={item} />)}
            </ArchivedSection>
          )}

          {unmatchedReviews.length > 0 && (
            <ArchivedSection title={t("Item reviews")}>
              <ArchivedNotes notes={unmatchedReviews} />
            </ArchivedSection>
          )}

          {(messages.length > 0 || hasOlderMessages) && (
            <ArchivedSection title={t("Messages")}>
              {hasOlderMessages && (
                <TimelineLoadMoreRow loading={olderMessagesLoading} disabled={olderMessagesLoading} onClick={onLoadOlderMessages} />
              )}
              {messages.map((message) => {
                const display = displayMessageContent(message, kind);
                return (
                  <article key={message.id} className="rounded-ui-8 border border-ui-border bg-ui-panel p-4">
                    <ArchivedEntry
                      author={tOwn(authorForMessage(message, kind), "You", "Planner", "Arbiter", "Consensus engine", "Final summary")}
                      createdAt={message.createdAt}
                      badges={message.status === "error" ? <StatusBadge tone="danger">{t("error")}</StatusBadge> : undefined}
                      content={display.content}
                      markdown={display.markdown}
                    />
                  </article>
                );
              })}
            </ArchivedSection>
          )}
        </div>
      </div>
    </div>
  );
};

const ArchivedSection = ({ title, children }: { title: string; children: ReactNode }): JSX.Element => (
  <section className="flex flex-col gap-2" aria-label={title}>
    <h3 className="text-ui-13 font-semibold text-ui-text-2">{title}</h3>
    {children}
  </section>
);

function findingsTitle(kind: ConversationKind, count: number): string {
  if (kind === "implementation-plan") return t("Plan items ({count})", { count });
  if (kind === "code-review") return t("Findings ({count})", { count });
  return t("Points ({count})", { count });
}
