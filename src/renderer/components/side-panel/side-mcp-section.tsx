import { useMemo } from "react";
import { PlugsConnectedIcon, PuzzlePieceIcon } from "@phosphor-icons/react";

import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import { formatChatTime } from "../chat/chat-format";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useSubagentProvidersActions } from "../chat/subagent-providers-context";
import { IconButton } from "../primitives";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { SidePanelHoverCard, type SideStatus } from "./side-panel-hover-card";
import { buildSidePanelMcpSummary, type SidePanelMcpServerRow, type SidePanelMcpStatus } from "./side-panel-mcp-data";
import { SidePanelSection } from "./side-panel-section";

export interface SideMcpSectionProps {
  conversation: Pick<Conversation, "metadata">;
  participants: readonly ChatParticipant[];
  memberTitle?: (participantId: string) => string;
  fold: SidePanelFoldState;
}

const MCP_TONE: Record<SidePanelMcpStatus, SideStatus["tone"]> = {
  failed: "danger",
  "needs-auth": "warning",
  mixed: "warning",
  pending: "info",
  connected: "success",
  disabled: "muted",
  unknown: "muted"
};

interface McpServerRowProps {
  server: SidePanelMcpServerRow;
}

const McpServerRow = ({ server }: McpServerRowProps): JSX.Element => {
  const tone = MCP_TONE[server.status];
  return (
    <li>
      <SidePanelHoverCard
        testId="chat-side-mcp-card"
        icon={PlugsConnectedIcon}
        category="MCP servers"
        status={{ label: server.statusLabel, tone }}
        title={server.name}
        comparison={
          <table className="chat-side-mcp-members">
            <thead>
              <tr><th>Member</th><th>Status</th><th>Tools</th><th>Updated</th></tr>
            </thead>
            <tbody>
              {server.members.map((member) => (
                <tr key={member.participantId}>
                  <th scope="row">
                    <span className="chat-side-mcp-member-who">
                      <ChatProviderMark member={{ kind: member.kind }} />
                      <span>{member.label}</span>
                    </span>
                  </th>
                  <td className={`chat-side-status is-${MCP_TONE[member.normalizedStatus]}`}>{member.statusLabel}</td>
                  <td>{member.toolCount ?? "N/A"}</td>
                  <td>{member.updatedAt && formatChatTime(member.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        }
      >
        <div className="chat-side-row is-static" tabIndex={0} data-testid="chat-side-mcp-row" data-mcp-status={server.status}>
          <span className="chat-side-row-icon" aria-hidden>
            <PlugsConnectedIcon size={13} />
          </span>
          <span className="chat-side-row-title">{server.name}</span>
          <span className={`chat-side-status is-${tone}`}>{server.statusLabel}</span>
        </div>
      </SidePanelHoverCard>
    </li>
  );
};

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
    <span className="chat-side-status is-danger" data-testid="chat-side-mcp-status">
      {summary.failedCount} failed
    </span>
  ) : summary.needsAuthCount > 0 ? (
    <span className="chat-side-status is-warning" data-testid="chat-side-mcp-status">
      {summary.needsAuthCount} needs auth
    </span>
  ) : !fold.open && summary.connectedCount > 0 ? (
    <span className="chat-side-status is-success" data-testid="chat-side-mcp-status">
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
