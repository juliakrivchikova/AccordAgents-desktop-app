import { useMemo } from "react";
import { HoverCard } from "radix-ui";
import { PlugsConnectedIcon, PuzzlePieceIcon } from "@phosphor-icons/react";

import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import { formatChatTime } from "../chat/chat-format";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useSubagentProvidersActions } from "../chat/subagent-providers-context";
import { IconButton } from "../primitives";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { buildSidePanelMcpSummary, type SidePanelMcpServerRow } from "./side-panel-mcp-data";
import { SidePanelSection } from "./side-panel-section";

export interface SideMcpSectionProps {
  conversation: Pick<Conversation, "metadata">;
  participants: readonly ChatParticipant[];
  memberTitle?: (participantId: string) => string;
  fold: SidePanelFoldState;
}

const McpServerRow = ({ server }: { server: SidePanelMcpServerRow }): JSX.Element => (
  <li>
    <HoverCard.Root openDelay={500} closeDelay={60}>
      <HoverCard.Trigger asChild>
        <div className="chat-side-row is-static" tabIndex={0} data-testid="chat-side-mcp-row" data-mcp-status={server.status}>
          <span className="chat-side-row-icon" aria-hidden>
            <PlugsConnectedIcon size={13} />
          </span>
          <span className="chat-side-row-title">{server.name}</span>
          <span className={`chat-side-mcp-status is-${server.status}`}>
            <i aria-hidden />
            <span>{server.statusLabel}</span>
          </span>
        </div>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content side="left" align="start" sideOffset={12} collisionPadding={8} className="chat-agent-card" data-testid="chat-side-mcp-card">
          <span className="chat-agent-card-title">{server.name}</span>
          <ul className="chat-side-mcp-members">
            {server.members.map((member) => (
              <li key={member.participantId} className="chat-side-mcp-member">
                <span className="chat-side-mcp-member-who">
                  <ChatProviderMark member={{ kind: member.kind }} />
                  <span>{member.label}</span>
                </span>
                <span className="chat-side-mcp-member-meta">
                  {[
                    member.statusLabel,
                    member.toolCount !== undefined ? `${member.toolCount} ${member.toolCount === 1 ? "tool" : "tools"}` : undefined,
                    member.updatedAt ? formatChatTime(member.updatedAt) : undefined
                  ].filter(Boolean).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  </li>
);

export const SideMcpSection = ({
  conversation,
  participants,
  memberTitle,
  fold
}: SideMcpSectionProps): JSX.Element | null => {
  const actions = useSubagentProvidersActions();
  const summary = useMemo(
    () => buildSidePanelMcpSummary(conversation, participants, memberTitle),
    [conversation.metadata.agentToolSurfaceByParticipant, conversation.metadata.mainSessionParticipantId, memberTitle, participants]
  );

  if (participants.length === 0 && !summary.hasAnyReport) {
    return null;
  }

  const headerStatus = summary.failedCount > 0 ? (
    <span className="chat-side-header-stat is-danger" data-testid="chat-side-mcp-status">
      <i aria-hidden />{summary.failedCount} failed
    </span>
  ) : summary.needsAuthCount > 0 ? (
    <span className="chat-side-header-stat is-warning" data-testid="chat-side-mcp-status">
      <i aria-hidden />{summary.needsAuthCount} needs auth
    </span>
  ) : !fold.open && summary.connectedCount > 0 ? (
    <span className="chat-side-header-stat is-muted" data-testid="chat-side-mcp-status">
      {summary.connectedCount} connected
    </span>
  ) : undefined;

  const uninstrumentedLabel = summary.uninstrumentedProviders
    .map((kind) => CLI_PROVIDER_SETUP[kind].label)
    .join(", ");

  return (
    <SidePanelSection
      title="MCP servers"
      count={summary.servers.length}
      fold={fold}
      status={headerStatus}
      testId="chat-side-mcp"
      foldTestId="chat-mcp-fold"
      action={actions?.openPlugins ? (
        <IconButton
          size="xs"
          icon={PuzzlePieceIcon}
          label="Plugins & Skills"
          tooltip="Plugins & Skills"
          data-testid="chat-side-mcp-plugins"
          onClick={actions.openPlugins}
        />
      ) : undefined}
    >
      {summary.servers.length > 0 ? (
        <ul className="chat-side-list">
          {summary.servers.map((server) => (
            <McpServerRow key={server.name} server={server} />
          ))}
        </ul>
      ) : summary.hasAnyReport ? (
        <p className="chat-side-empty" data-testid="chat-side-mcp-empty">No MCP servers reported</p>
      ) : !uninstrumentedLabel ? (
        <p className="chat-side-empty" data-testid="chat-side-mcp-empty">No report yet</p>
      ) : null}
      {uninstrumentedLabel && (
        <div className="chat-side-mcp-note" data-testid="chat-side-mcp-uninstrumented">
          <span>{uninstrumentedLabel}</span>
          <span>Not reported by CLI</span>
        </div>
      )}
      {(summary.latestUpdatedAt || summary.omittedServers > 0) && (
        <div className="chat-side-mcp-note" data-testid="chat-side-mcp-meta">
          <span>{summary.latestUpdatedAt ? `Last report ${formatChatTime(summary.latestUpdatedAt)}` : ""}</span>
          {summary.omittedServers > 0 && <span>+{summary.omittedServers} more</span>}
        </div>
      )}
    </SidePanelSection>
  );
};
