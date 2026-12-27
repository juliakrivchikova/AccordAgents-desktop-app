import * as React from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { TERMINAL_SCROLLBACK_LINES } from "../../../shared/terminal";
import { isWindowsPlatform } from "../../lib/platform";
import { terminalPort } from "./terminal-port";

import type { TerminalFocusRequest } from "./use-terminal-panel";

const MONO_SAMPLE = "Aa0Яя";

export interface TerminalViewProps {
  terminalId: string;
  /** The tab is the selected one, the panel is open and the shell is alive. */
  shown: boolean;
  /** Explicit focus request targeting one terminal; consumed once so showing a
   *  tab on a project switch never steals keyboard focus from the composer. */
  focusRequest?: TerminalFocusRequest;
}

/** One terminal tab: an xterm.js screen tied to its shell in the host while
 *  it is on screen. */
export function TerminalView({ terminalId, shown, focusRequest }: TerminalViewProps): JSX.Element {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const terminalRef = React.useRef<Terminal>();
  const fitRef = React.useRef<FitAddon>();
  const webglRef = React.useRef<WebglAddon | null>();
  const lastFocusedSeqRef = React.useRef(0);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    let dark = isDarkTheme();
    let appearanceRev = document.documentElement.dataset.appearanceRev ?? "";
    const terminal = new Terminal({
      fontFamily: cssValue("--app-terminal-font") || "Menlo, monospace",
      fontSize: terminalFontSize(),
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: TERMINAL_SCROLLBACK_LINES,
      theme: terminalTheme(),
      macOptionClickForcesSelection: true,
      // Links a program prints open in the system browser, as in Terminal
      // and Codex, never in a window of this app.
      linkHandler: {
        activate: (_event, uri) => {
          if (/^https?:\/\//i.test(uri)) void window.consensus.openExternal(uri);
        }
      }
    });
    // As in Windows' own terminal: Ctrl+C copies a selection and interrupts
    // only without one, Ctrl+V pastes. A Mac has Cmd for both.
    if (isWindowsPlatform()) {
      let copied = false;
      terminal.attachCustomKeyEventHandler((event) => {
        if (event.type !== "keydown" || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return true;
        if (event.code === "KeyV") return false;
        if (event.code !== "KeyC") return true;
        // The key still held after a copy interrupts nothing.
        if (event.repeat && copied) return false;
        copied = terminal.hasSelection();
        if (!copied) return true;
        event.preventDefault();
        void navigator.clipboard.writeText(terminal.getSelection()).catch(() => undefined);
        terminal.clearSelection();
        return false;
      });
    }
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    // The bundled mono faces load on first use (Latin and Cyrillic, upright and
    // italic, are separate files). A terminal opened before they arrive measured its cells and drew
    // its glyphs with the fallback font: once it lands, measure again (xterm
    // ignores setting an option to its current value, hence the size nudge)
    // and redraw the glyphs.
    const monoFaces = [`${terminal.options.fontSize}px "JetBrains Mono Variable"`, `italic ${terminal.options.fontSize}px "JetBrains Mono Variable"`];
    const monoReady = monoFaces.every((face) => document.fonts.check(face, MONO_SAMPLE));
    terminal.open(container);
    terminalRef.current = terminal;
    fitRef.current = fit;
    let disposed = false;
    if (!monoReady) {
      void Promise.all(monoFaces.map((face) => document.fonts.load(face, MONO_SAMPLE))).then(() => {
        if (disposed) return;
        const size = terminal.options.fontSize ?? 12;
        terminal.options.fontSize = size + 1;
        terminal.options.fontSize = size;
        terminal.clearTextureAtlas();
        // A hidden tab has no size to fit to; showing it fits it.
        if (container.getClientRects().length > 0) safeFit(fit);
      }).catch(() => undefined);
    }

    const input = terminal.onData((data) => terminalPort.send({ type: "input", terminalId, data }));
    const resize = terminal.onResize(({ cols, rows }) => terminalPort.send({ type: "resize", terminalId, cols, rows }));
    // The window's class changes on every focus change; repaint only when the
    // theme mode or appearance revision actually changed.
    const themeObserver = new MutationObserver(() => {
      const nextDark = isDarkTheme();
      const nextRev = document.documentElement.dataset.appearanceRev ?? "";
      if (nextDark === dark && nextRev === appearanceRev) return;
      dark = nextDark;
      appearanceRev = nextRev;
      terminal.options.theme = terminalTheme();
      const nextFontSize = terminalFontSize();
      if (terminal.options.fontSize !== nextFontSize) {
        terminal.options.fontSize = nextFontSize;
        if (container.getClientRects().length > 0) safeFit(fit);
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-appearance-rev"]
    });

    return () => {
      disposed = true;
      themeObserver.disconnect();
      input.dispose();
      resize.dispose();
      webglRef.current?.dispose();
      webglRef.current = undefined;
      terminal.dispose();
      terminalRef.current = undefined;
      fitRef.current = undefined;
    };
  }, [terminalId]);

  // On screen: drawn through WebGL, fitted to the panel and attached to its
  // shell, which sends the screen as it is now and then live output. Off
  // screen: detached, so its output costs this window nothing.
  React.useEffect(() => {
    const terminal = terminalRef.current;
    const fit = fitRef.current;
    const container = containerRef.current;
    if (!shown || !terminal || !fit || !container) return undefined;
    // One GL context per terminal, made the first time it is shown and kept:
    // making one on every show would pile them up faster than the browser
    // frees them. null: this terminal draws with the DOM renderer.
    if (webglRef.current === undefined) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          webglRef.current = null;
        });
        terminal.loadAddon(webgl);
        webglRef.current = webgl;
      } catch {
        webglRef.current = null;
      }
    }
    safeFit(fit);
    const unregister = terminalPort.register(terminalId, {
      size: () => ({ cols: terminal.cols, rows: terminal.rows }),
      onSnapshot: (serialized) => {
        // Reset in order with what xterm still has queued (reset() would act
        // at once and let older queued output land on the cleared screen).
        terminal.write(`\x1bc${serialized}`);
      },
      onData: (data) => {
        terminal.write(data, () => terminalPort.send({ type: "ack", terminalId, chars: data.length }));
      }
    });
    const sizeObserver = new ResizeObserver(() => safeFit(fit));
    sizeObserver.observe(container);
    return () => {
      sizeObserver.disconnect();
      unregister();
    };
  }, [shown, terminalId]);

  React.useEffect(() => {
    if (!shown || !focusRequest || focusRequest.terminalId !== terminalId) return;
    if (focusRequest.seq <= lastFocusedSeqRef.current) return;
    lastFocusedSeqRef.current = focusRequest.seq;
    terminalRef.current?.focus();
  }, [focusRequest, shown, terminalId]);

  return <div ref={containerRef} className="terminal-view" data-terminal-id={terminalId} hidden={!shown} />;
}

function safeFit(fit: FitAddon): void {
  try {
    fit.fit();
  } catch {
    // Not laid out yet; the next resize fits it.
  }
}

function isDarkTheme(): boolean {
  return document.documentElement.classList.contains("dark");
}

function cssValue(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function terminalFontSize(): number {
  const delta = Number.parseFloat(cssValue("--ui-font-delta"));
  const safeDelta = Number.isFinite(delta) ? delta : 0;
  return Math.max(10, Math.min(18, Math.round(12 + safeDelta)));
}

function terminalTheme(): ITheme {
  const color = (name: string): string | undefined => cssValue(`--app-terminal-${name}`) || undefined;
  return {
    background: color("bg"),
    foreground: color("fg"),
    cursor: color("cursor"),
    cursorAccent: color("bg"),
    selectionBackground: color("selection"),
    black: color("black"),
    red: color("red"),
    green: color("green"),
    yellow: color("yellow"),
    blue: color("blue"),
    magenta: color("magenta"),
    cyan: color("cyan"),
    white: color("white"),
    brightBlack: color("bright-black"),
    brightRed: color("bright-red"),
    brightGreen: color("bright-green"),
    brightYellow: color("bright-yellow"),
    brightBlue: color("bright-blue"),
    brightMagenta: color("bright-magenta"),
    brightCyan: color("bright-cyan"),
    brightWhite: color("bright-white")
  };
}
