import { Button } from "@/components/ui/button";
import type { Conversation, ConversationKind, Finding } from "../../../shared/types";
import { labelForKind } from "../../app/conversation-helpers";
import { MarkdownText } from "../content/markdown-text";
import { authorForMessage } from "../conversation/conversation-display";

export interface ArchivedConversationViewProps {
  conversation?: Conversation;
  kind: ConversationKind;
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  onLoadOlderMessages: () => void;
}

export const ArchivedConversationView = ({
  conversation,
  kind,
  hasOlderMessages,
  olderMessagesLoading,
  onLoadOlderMessages
}: ArchivedConversationViewProps): JSX.Element => {
  if (!conversation) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-ui-13 text-ui-muted">
        No archived conversation selected.
      </div>
    );
  }

  const visibleMessages = conversation.messages.filter((message) => !message.progressPhase && message.content.trim().length > 0);
  const findings = conversation.findings ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-ui-bg">
      <header className="flex items-center justify-between gap-3 border-b border-ui-border px-6 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-ui-16 font-semibold text-ui-fg">{conversation.title || labelForKind(kind)}</h2>
          <p className="text-ui-12 text-ui-muted">
            {labelForKind(kind)} (archived read-only view)
          </p>
        </div>
        <span className="shrink-0 rounded-ui-8 border border-ui-border bg-ui-surface px-2.5 py-1 text-ui-12 text-ui-muted">
          Read-only archive
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          {hasOlderMessages && (
            <div className="flex justify-center">
              <Button variant="outline" size="sm" disabled={olderMessagesLoading} onClick={onLoadOlderMessages}>
                {olderMessagesLoading ? "Loading earlier messages..." : "Load earlier messages"}
              </Button>
            </div>
          )}

          {visibleMessages.map((message) => (
            <article key={message.id} className="rounded-ui-8 border border-ui-border bg-ui-surface p-4">
              <div className="mb-2 flex items-center justify-between gap-2 text-ui-12 text-ui-muted">
                <strong className="font-medium text-ui-fg">{authorForMessage(message, kind)}</strong>
                {message.createdAt && <span>{new Date(message.createdAt).toLocaleString()}</span>}
              </div>
              <div className="text-ui-14 text-ui-fg">
                <MarkdownText content={message.content} />
              </div>
            </article>
          ))}

          {findings.length > 0 && (
            <section className="mt-2 flex flex-col gap-3">
              <h3 className="text-ui-14 font-semibold text-ui-fg">Findings ({findings.length})</h3>
              {findings.map((finding) => (
                <ArchivedFindingCard key={finding.id} finding={finding} />
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

const ArchivedFindingCard = ({ finding }: { finding: Finding }): JSX.Element => (
  <details className="rounded-ui-8 border border-ui-border bg-ui-surface p-4">
    <summary className="cursor-pointer list-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui-14 font-medium text-ui-fg">{finding.title}</span>
        <span className="text-ui-12 text-ui-muted">
          {finding.severity}, {finding.status}
        </span>
      </div>
      {finding.sourceParticipantLabel && (
        <div className="mt-1 text-ui-12 text-ui-muted">
          {finding.sourceParticipantLabel}
        </div>
      )}
    </summary>
    <div className="mt-3 flex flex-col gap-2 border-t border-ui-border pt-3 text-ui-13 text-ui-fg">
      {finding.description && <MarkdownText content={finding.description} />}
      {finding.claim && <MarkdownText content={finding.claim} />}
      {finding.evidence && <MarkdownText content={finding.evidence} />}
      {finding.action && <MarkdownText content={finding.action} />}
      {finding.rounds.length > 0 && (
        <div className="mt-1 flex flex-col gap-2">
          {finding.rounds.map((round, index) => (
            <div key={round.id || `${finding.id}-round-${index}`} className="rounded-ui-8 bg-ui-bg p-3 text-ui-12">
              <div className="mb-1 font-medium text-ui-muted">
                {round.participantLabel} ({round.stance})
              </div>
              <MarkdownText content={round.content} />
            </div>
          ))}
        </div>
      )}
    </div>
  </details>
);
