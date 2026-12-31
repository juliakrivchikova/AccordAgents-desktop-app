import { ArrowSquareOutIcon, PlayIcon, StopIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { browserAddressLabel, type BrowserDevServer, type BrowserDevServers, type BrowserDevServerStatus } from "../../../shared/browser";
import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import { IconButton } from "../primitives";
import { browserCommand, devServerCommand } from "./browser-commands";

const STATUS: Record<BrowserDevServerStatus, { label: AppText; dot: string }> = {
  stopped: { label: "Stopped", dot: "bg-ui-text-3" },
  starting: { label: "Starting", dot: "bg-ui-warning" },
  running: { label: "Running", dot: "bg-ui-success" },
  failed: { label: "Failed", dot: "bg-ui-danger" }
};

interface DevServerRowProps {
  conversationId: string;
  machineId?: string;
  server: BrowserDevServer;
  onOpened?: () => void;
}

const DevServerRow = ({ conversationId, machineId, server, onOpened }: DevServerRowProps): JSX.Element => {
  useLocale();
  const { label, dot } = STATUS[server.status];
  const { command, name } = server;
  const up = server.status === "running" || server.status === "starting";
  return (
    <div className="flex min-h-10 items-center gap-2 rounded-ui-8 px-2 py-1" data-testid="dev-server-row" data-status={server.status}>
      <span className={cn("size-1.5 shrink-0 rounded-full transition-colors duration-120", dot)} role="img" aria-label={t(label)} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-13 text-ui-text">{server.name}</div>
        {server.error && <div className="truncate text-ui-11 text-ui-danger">{tMessage(server.error)}</div>}
        <div className="truncate text-ui-11 text-ui-text-3">{up || !command ? browserAddressLabel(server.url) : command}</div>
      </div>
      {(server.status === "running" || !server.command) && (
        <IconButton
          label={t("Open {name}", { name: server.name })}
          icon={ArrowSquareOutIcon}
          onClick={() => {
            void browserCommand(conversationId, { type: "open", address: server.url, reuseTab: true, machineId });
            onOpened?.();
          }}
        />
      )}
      {command && (
        <IconButton
          label={up ? t("Stop {name}", { name }) : t("Start {name}", { name })}
          // The whole of what it runs: the row shows as much as fits.
          tooltip={up ? undefined : command}
          icon={up ? StopIcon : PlayIcon}
          iconWeight="fill"
          onClick={() => void devServerCommand(conversationId, up ? { type: "stop", name } : { type: "start", name, command }, machineId)}
        />
      )}
    </div>
  );
};

interface DevServerListProps {
  conversationId: string;
  /** The machine they are on; none: this computer. */
  machineId?: string;
  servers: BrowserDevServers;
  /** One of them was opened: the menu it is in closes. */
  onOpened?: () => void;
}

/** The dev servers of the chat's project, from its `.claude/launch.json`. */
export const DevServerList = ({ conversationId, machineId, servers, onOpened }: DevServerListProps): JSX.Element => {
  useLocale();
  const problem = servers.problem && <p role="alert" className="px-2 py-1.5 text-ui-12 text-ui-danger">{tMessage(servers.problem)}</p>;
  if (problem && servers.servers.length === 0) return problem;
  if (servers.servers.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2 px-2 py-1.5 text-ui-12 text-ui-text-2">
        <span>{servers.configPath ? t("{path} lists no servers yet.", { path: servers.configPath }) : t("Dev servers are listed in .claude/launch.json, which this project does not have yet.")}</span>
        {!servers.configPath && (
          <Button size="xs" variant="outline" onClick={() => void devServerCommand(conversationId, { type: "create-config" }, machineId)}>{t("Create from package.json")}</Button>
        )}
      </div>
    );
  }
  const running = servers.servers.filter((server) => server.command && (server.status === "running" || server.status === "starting"));
  return (
    <div className="flex flex-col">
      {problem}
      {servers.servers.map((server) => <DevServerRow key={server.name} conversationId={conversationId} machineId={machineId} server={server} onOpened={onOpened} />)}
      {running.length > 1 && (
        <Button size="xs" variant="ghost" className="mt-1 self-start" onClick={() => void devServerCommand(conversationId, { type: "stop-all" }, machineId)}>{t("Stop all")}</Button>
      )}
    </div>
  );
};
