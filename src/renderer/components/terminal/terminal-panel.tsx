import * as React from "react";
import { PlusIcon, TerminalWindowIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import { usePanelMotion } from "../../lib/use-panel-motion";
import { IconButton } from "../primitives";
import { useTerminalPanelResize } from "./terminal-panel-resize";
import type { TerminalPanelState } from "./use-terminal-panel";

export interface TerminalPanelProps {
  state: TerminalPanelState;
}

// xterm.js and its renderer load only once a terminal is opened, not with
// the app.
const TerminalView = React.lazy(() => import("./terminal-view").then((module) => ({ default: module.TerminalView })));

/**
 * The terminal panel under the chat: tabs of shells scoped to the open
 * project's folder, with a way back when the terminal host stopped.
 */
export const TerminalPanel = ({ state }: TerminalPanelProps): JSX.Element | null => {
  useLocale();
  const panelRef = React.useRef<HTMLElement>(null);
  // While dragging, only the panel follows the pointer; the height is saved
  // once, when the drag ends.
  const { resizing, dragHeight, startResize } = useTerminalPanelResize(panelRef, state.setHeight);
  const active = state.terminals.find((terminal) => terminal.terminalId === state.activeTerminalId);

  // It slides from the window's lower edge; the content above takes its new
  // height at once (terminal.css).
  const moving = usePanelMotion(state.open, state.scope);
  // Without the project's last terminal there is nothing left to slide out.
  const motion = state.terminals.length > 0 ? moving : undefined;
  const closing = motion === "closing";
  const height = dragHeight ?? state.height;

  if (!state.allTerminals.length) return null;

  return (
    <section
      ref={panelRef}
      className="terminal-panel"
      data-resizing={resizing ? "true" : undefined}
      data-testid="terminal-panel"
      aria-label={t("Terminal")}
      hidden={!state.open && !closing}
      data-motion={motion}
      // Leaving, it takes no keys: what is typed next is not the shell's.
      {...(closing ? { inert: "" } : {})}
      style={{ height, marginTop: closing ? -height : undefined }}
      onDragOver={(event) => {
        // A file dropped anywhere on the panel must not open in the window.
        event.preventDefault();
        event.dataTransfer.dropEffect = active && !active.lost ? "copy" : "none";
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (!active || active.lost) return;
        // As in Terminal and Codex: a dropped file types its quoted path.
        const paths = [...event.dataTransfer.files]
          .map((file) => window.consensus.terminalPathForFile(file))
          .filter(Boolean)
          .map(shellQuote);
        if (paths.length) state.typeIntoActive(`${paths.join(" ")} `);
      }}
    >
      <div
        className="terminal-panel-resizer"
        role="separator"
        aria-label={t("Resize terminal")}
        aria-orientation="horizontal"
        onPointerDown={startResize}
      />
      <div className="terminal-panel-header">
        <div className="terminal-panel-tabs" role="tablist" aria-label={t("Terminals")}>
          {state.terminals.map((terminal) => {
            const selected = terminal.terminalId === state.activeTerminalId;
            return (
              <div
                key={terminal.terminalId}
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={cn("terminal-panel-tab", selected && "is-selected")}
                title={terminal.cwd}
                data-testid="terminal-tab"
                onClick={() => state.selectTerminal(terminal.terminalId)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") state.selectTerminal(terminal.terminalId);
                }}
              >
                <TerminalWindowIcon className="terminal-panel-tab-icon" aria-hidden />
                <span className="terminal-panel-tab-title">{terminal.title}</span>
                <IconButton
                  label={t("Close terminal")}
                  icon={XIcon}
                  size="xs"
                  className="terminal-panel-tab-close"
                  data-testid="terminal-tab-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    state.closeTerminal(terminal.terminalId);
                  }}
                />
              </div>
            );
          })}
          <IconButton
            label={t("New terminal")}
            icon={PlusIcon}
            data-testid="terminal-new"
            disabled={state.creating}
            onClick={state.newTerminal}
          />
        </div>
        <IconButton label={t("Hide terminal")} icon={XIcon} data-testid="terminal-hide" onClick={state.close} />
      </div>
      <div className="terminal-panel-body">
        <React.Suspense fallback={null}>
          {state.allTerminals.map((terminal) => (
            <TerminalView
              key={terminal.terminalId}
              terminalId={terminal.terminalId}
              shown={(state.open || closing) && state.pageVisible && !terminal.lost && terminal.terminalId === state.activeTerminalId}
              focusRequest={state.focusRequest}
            />
          ))}
        </React.Suspense>
        {active?.lost && (
          <div className="terminal-panel-lost" role="alert" data-testid="terminal-lost">
            <p className="terminal-panel-lost-title">{t("The terminal stopped unexpectedly")}</p>
            <p className="terminal-panel-lost-text">{t("Restart it to continue. Commands that were running in it were stopped.")}</p>
            <Button size="sm" onClick={state.restart} disabled={state.restarting}>{t("Restart")}</Button>
          </div>
        )}
      </div>
    </section>
  );
};

/** A path as one shell word. */
function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}
