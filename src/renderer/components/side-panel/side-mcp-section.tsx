import { useMemo, useState } from "react";
import { PlugsConnectedIcon, PuzzlePieceIcon } from "@phosphor-icons/react";

import { t, useLocale, type AppText, tOwn } from "@/renderer/lib/i18n";
import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import { formatChatTime } from "../chat/chat-format";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useSubagentProvidersActions } from "../chat/subagent-providers-context";
import { IconButton } from "../primitives";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { SidePanelHoverCard, type SideStatus } from "./side-panel-hover-card";
import { buildSidePanelMcpSummary, type SidePanelMcpKind, type SidePanelMcpServerRow, type SidePanelMcpStatus } from "./side-panel-mcp-data";
import { SIDE_PANEL_PREVIEW_LIMIT, SidePanelSection, SidePanelShowAll } from "./side-panel-section";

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

const MCP_KINDS: ReadonlyArray<{ kind: SidePanelMcpKind; title: AppText; category: AppText }> = [
  { kind: "connector", title: "Connectors", category: "Connector" },
  { kind: "server", title: "Servers", category: "MCP server" },
  { kind: "plugin", title: "From plugins", category: "Plugin server" }
];

/** The app's own word for a status, or the CLI's where the app has none. */
const statusText = (label: string): string => tOwn(label, "Reported", "Connected", "Pending", "Needs auth", "Disabled", "Cancelled", "Failed", "Mixed");

/** A working server needs no word: its row says what it gives. */
function rowNote(server: SidePanelMcpServerRow): string {
  if (server.status !== "connected") return statusText(server.statusLabel);
  const counts = server.members.flatMap((member) => member.toolCount ?? []);
  if (counts.length === 0) return statusText(server.statusLabel);
  const most = Math.max(...counts);
  return t(most === 1 ? "{count} tool" : "{count} tools", { count: most });
}

interface McpServerRowProps {
  server: SidePanelMcpServerRow;
  category: AppText;
  /** Whose CLI has it: only where the chat has more than one kind of CLI. */
  showProviders: boolean;
}

const McpServerRow = ({ server, category, showProviders }: McpServerRowProps): JSX.Element => {
  useLocale();
  const tone = MCP_TONE[server.status];
  const kinds = [...new Set(server.members.map((member) => member.kind))];
  return (
    <li>
      <SidePanelHoverCard
        testId="chat-side-mcp-card"
        icon={PlugsConnectedIcon}
        category={t(category)}
        status={{ label: statusText(server.statusLabel), tone }}
        title={server.name}
        comparison={
          <table className="chat-side-mcp-members">
            <thead>
              <tr><th>{t("Member")}</th><th>{t("Status")}</th><th>{t("Tools")}</th><th>{t("Updated")}</th></tr>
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
                  <td className={`chat-side-status is-${MCP_TONE[member.normalizedStatus]}`}>{statusText(member.statusLabel)}</td>
                  <td>{member.toolCount ?? t("N/A")}</td>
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
          {showProviders && (
            <span className="chat-side-mcp-providers">
              {kinds.map((kind) => <ChatProviderMark key={kind} member={{ kind }} />)}
            </span>
          )}
          <span className={`chat-side-status is-${server.status === "connected" ? "muted" : tone}`}>{rowNote(server)}</span>
        </div>
      </SidePanelHoverCard>
    </li>
  );
};

interface McpGroupProps {
  title: AppText;
  category: AppText;
  servers: readonly SidePanelMcpServerRow[];
  showProviders: boolean;
}

/** One kind of server: what needs attention is always in view, the rest up
 *  to the panel's preview until it is unfolded. */
const McpGroup = ({ title, category, servers, showProviders }: McpGroupProps): JSX.Element | null => {
  useLocale();
  const [expanded, setExpanded] = useState(false);
  if (servers.length === 0) return null;
  const attention = servers.filter((server) => server.status === "failed" || server.status === "needs-auth" || server.status === "mixed").length;
  const shown = expanded ? servers : servers.slice(0, Math.max(SIDE_PANEL_PREVIEW_LIMIT, attention));
  return (
    <div className="chat-side-mcp-group" data-testid="chat-side-mcp-group">
      <div className="chat-side-mcp-group-title">
        <span>{t(title)}</span>
        <span className="chat-side-fold-count">{servers.length}</span>
      </div>
      <ul className="chat-side-list">
        {shown.map((server) => (
          <McpServerRow key={server.key} server={server} category={category} showProviders={showProviders} />
        ))}
      </ul>
      {(expanded || shown.length < servers.length) && (
        <SidePanelShowAll total={servers.length} expanded={expanded} onToggle={() => setExpanded(!expanded)} />
      )}
    </div>
  );
};

export const SideMcpSection = ({
  conversation,
  participants,
  memberTitle,
  fold
}: SideMcpSectionProps): JSX.Element | null => {
  useLocale();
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
      {t("{count} failed", { count: summary.failedCount })}
    </span>
  ) : summary.needsAuthCount > 0 ? (
    <span className="chat-side-status is-warning" data-testid="chat-side-mcp-status">
      {t("{count} needs auth", { count: summary.needsAuthCount })}
    </span>
  ) : !fold.open && summary.connectedCount > 0 ? (
    <span className="chat-side-status is-success" data-testid="chat-side-mcp-status">
      {t("{count} connected", { count: summary.connectedCount })}
    </span>
  ) : undefined;

  const showProviders = new Set(summary.servers.flatMap((server) => server.members.map((member) => member.kind))).size > 1;
  const uninstrumentedLabel = summary.uninstrumentedProviders
    .map((kind) => CLI_PROVIDER_SETUP[kind].label)
    .join(", ");

  return (
    <SidePanelSection
      title={t("MCP and connectors")}
      fold={fold}
      status={headerStatus}
      testId="chat-side-mcp"
      foldTestId="chat-mcp-fold"
      action={actions?.openPlugins ? (
        <IconButton
          size="xs"
          icon={PuzzlePieceIcon}
          label={t("Plugins & Skills")}
          tooltip={t("Plugins & Skills")}
          data-testid="chat-side-mcp-plugins"
          onClick={actions.openPlugins}
        />
      ) : undefined}
    >
      {summary.servers.length > 0 ? (
        MCP_KINDS.map(({ kind, title, category }) => (
          <McpGroup
            key={kind}
            title={title}
            category={category}
            servers={summary.servers.filter((server) => server.kind === kind)}
            showProviders={showProviders}
          />
        ))
      ) : summary.hasAnyReport ? (
        <p className="chat-side-empty" data-testid="chat-side-mcp-empty">{t("No MCP servers reported")}</p>
      ) : !uninstrumentedLabel ? (
        <p className="chat-side-empty" data-testid="chat-side-mcp-empty">{t("No report yet")}</p>
      ) : null}
      {uninstrumentedLabel && (
        <div className="chat-side-mcp-note" data-testid="chat-side-mcp-uninstrumented">
          <span>{uninstrumentedLabel}</span>
          <span>{t("Not reported by CLI")}</span>
        </div>
      )}
      {(summary.latestUpdatedAt || summary.omittedServers > 0) && (
        <div className="chat-side-mcp-note" data-testid="chat-side-mcp-meta">
          <span>{summary.latestUpdatedAt ? t("Last report {time}", { time: formatChatTime(summary.latestUpdatedAt) }) : ""}</span>
          {summary.omittedServers > 0 && <span>{t("+{count} more", { count: summary.omittedServers })}</span>}
        </div>
      )}
    </SidePanelSection>
  );
};
