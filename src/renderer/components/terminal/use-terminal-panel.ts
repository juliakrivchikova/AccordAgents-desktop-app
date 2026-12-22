import * as React from "react";
import { toast } from "sonner";
import { terminalWorkspaceKey, type TerminalSummary } from "../../../shared/terminal";
import { terminalPort } from "./terminal-port";
import {
  pruneTerminalScopeState,
  removeTerminalFromScopes,
  resolveActiveTerminalId,
  terminalsForWorkspace
} from "./terminal-scope";

const HEIGHT_STORAGE_KEY = "accordagents.terminalPanel.height";
const OPEN_BY_SCOPE_STORAGE_KEY = "accordagents.terminalPanel.openByScope";
const ACTIVE_BY_SCOPE_STORAGE_KEY = "accordagents.terminalPanel.activeByScope";
export const TERMINAL_PANEL_DEFAULT_HEIGHT = 260;
export const TERMINAL_PANEL_MIN_HEIGHT = 120;

/** Last resolved realpath per requested repoPath, used only as an immediate
 *  non-flickering hint while `terminalWorkspaceRoot` re-checks the current target. */
const resolvedWorkspaceRoots = new Map<string, string | null>();

export interface TerminalFocusRequest {
  terminalId: string;
  seq: number;
}

export interface TerminalPanelState {
  open: boolean;
  /** The project whose terminals show; absent until what the window showed
   *  before a reload is back. The panel moves only within one. */
  scope?: string;
  /** Tabs belonging to the current project folder. */
  terminals: TerminalSummary[];
  /** Every live shell across all projects (kept mounted while hidden so
   *  background processes and xterm state survive project switches). */
  allTerminals: TerminalSummary[];
  activeTerminalId?: string;
  height: number;
  focusRequest?: TerminalFocusRequest;
  creating: boolean;
  restarting: boolean;
  /** The window is on screen: a minimized, covered or other-Space window
   *  shows no terminal, so its slowed-down page never holds a shell back. */
  pageVisible: boolean;
  toggle: () => void;
  close: () => void;
  newTerminal: () => void;
  /** A new tab in a folder of a project ("" its own folder): the project menus' Open in Terminal. */
  newTerminalIn: (repoPath: string, folder: string) => void;
  selectTerminal: (terminalId: string) => void;
  closeTerminal: (terminalId: string) => void;
  /** Sends text to the shown terminal as if typed (a dropped file's path). */
  typeIntoActive: (text: string) => void;
  restart: () => void;
  setHeight: (height: number) => void;
}

/**
 * The terminal panel's state: tabs and open state are scoped per project
 * folder (the User, 2026-12-04). Switching to another project shows only its
 * tabs (or hides the panel when that project has none yet, without spawning a
 * shell until asked), while shells in other projects keep running in the
 * background.
 */
export function useTerminalPanel(repoPath: string | undefined, ready = true): TerminalPanelState {
  const workspaceRoot = useWorkspaceRoot(repoPath);
  const scopeKey = terminalWorkspaceKey(workspaceRoot);
  const [allTerminals, setAllTerminals] = React.useState<TerminalSummary[]>([]);
  const [openByScope, setOpenByScope] = React.useState<Record<string, boolean>>({});
  const [activeByScope, setActiveByScope] = React.useState<Record<string, string>>({});
  const [height, setHeightState] = React.useState(readStoredHeight);
  const [focusRequest, setFocusRequest] = React.useState<TerminalFocusRequest>();
  const focusSeqRef = React.useRef(0);
  const [creatingScopes, setCreatingScopes] = React.useState<ReadonlySet<string>>(() => new Set());
  const [restarting, setRestarting] = React.useState(false);
  const [pageVisible, setPageVisible] = React.useState(() => document.visibilityState === "visible");

  const scopedTerminals = React.useMemo(
    () => terminalsForWorkspace(allTerminals, workspaceRoot),
    [allTerminals, workspaceRoot]
  );
  const activeTerminalId = resolveActiveTerminalId(scopedTerminals, activeByScope[scopeKey]);
  const open = ready && Boolean(openByScope[scopeKey]) && scopedTerminals.length > 0;
  const creating = creatingScopes.has(scopeKey);

  const repoPathRef = React.useRef(repoPath);
  repoPathRef.current = repoPath;
  const stateRef = React.useRef({
    ready,
    open,
    scopeKey,
    scopedTerminals,
    activeTerminalId,
    allTerminals,
    openByScope,
    activeByScope,
    creatingScopes
  });
  stateRef.current = { ready, open, scopeKey, scopedTerminals, activeTerminalId, allTerminals, openByScope, activeByScope, creatingScopes };

  const requestFocus = React.useCallback((terminalId: string | undefined) => {
    if (!terminalId) return;
    focusSeqRef.current += 1;
    setFocusRequest({ terminalId, seq: focusSeqRef.current });
  }, []);

  // What the window showed before a reload, read once before anything here
  // writes it again.
  const [restore] = React.useState(() => ({
    openByScope: readStoredRecord<boolean>(OPEN_BY_SCOPE_STORAGE_KEY, (value): value is boolean => value === true),
    activeByScope: readStoredRecord<string>(ACTIVE_BY_SCOPE_STORAGE_KEY, (value): value is string => typeof value === "string" && value.length > 0)
  }));
  const [restored, setRestored] = React.useState(false);

  const applyList = React.useCallback((next: TerminalSummary[], seedOpen?: Record<string, boolean>, seedActive?: Record<string, string>) => {
    const pruned = pruneTerminalScopeState(
      next,
      seedOpen ?? stateRef.current.openByScope,
      seedActive ?? stateRef.current.activeByScope
    );
    stateRef.current = { ...stateRef.current, allTerminals: next, ...pruned };
    setAllTerminals(next);
    setOpenByScope(pruned.openByScope);
    setActiveByScope(pruned.activeByScope);
  }, []);

  // After a window reload the shells are still running: take them back.
  React.useEffect(() => {
    let cancelled = false;
    void window.consensus.listTerminals().then((result) => {
      if (cancelled) return;
      applyList(result.terminals, restore.openByScope, restore.activeByScope);
    }).catch(() => undefined).finally(() => {
      if (!cancelled) setRestored(true);
    });
    const off = window.consensus.onTerminalHostState((event) => {
      if (event.hostState !== "running") terminalPort.drop();
      else terminalPort.ensureConnected();
      applyList(event.terminals);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [applyList, restore]);

  React.useEffect(() => {
    const onVisibility = (): void => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  React.useEffect(() => {
    if (!restored) return;
    window.sessionStorage.setItem(OPEN_BY_SCOPE_STORAGE_KEY, JSON.stringify(openByScope));
    window.sessionStorage.setItem(ACTIVE_BY_SCOPE_STORAGE_KEY, JSON.stringify(activeByScope));
  }, [openByScope, activeByScope, restored]);

  const createTerminal = React.useCallback(async (target?: { repoPath: string; folder: string }): Promise<void> => {
    if (!stateRef.current.ready) return;
    const requestedRepoPath = (target ? target.repoPath : repoPathRef.current)?.trim() || undefined;
    // A tab asked for another project (its project menu) waits on that project's own scope.
    const requestedScope = target && requestedRepoPath !== repoPathRef.current?.trim()
      ? terminalWorkspaceKey(resolvedWorkspaceRoots.get(requestedRepoPath ?? "") ?? requestedRepoPath ?? null)
      : stateRef.current.scopeKey;
    if (stateRef.current.creatingScopes.has(requestedScope)) return;
    const nextPending = new Set(stateRef.current.creatingScopes);
    nextPending.add(requestedScope);
    stateRef.current = { ...stateRef.current, creatingScopes: nextPending };
    setCreatingScopes(nextPending);
    try {
      const terminal = await window.consensus.createTerminal({ repoPath: requestedRepoPath, ...(target?.folder ? { folder: target.folder } : {}) });
      if (requestedRepoPath) resolvedWorkspaceRoots.set(requestedRepoPath, terminal.workspaceRoot);
      const createdScope = terminalWorkspaceKey(terminal.workspaceRoot);
      setAllTerminals((current) => (current.some((item) => item.terminalId === terminal.terminalId) ? current : [...current, terminal]));
      setActiveByScope((current) => ({ ...current, [createdScope]: terminal.terminalId }));
      setOpenByScope((current) => ({ ...current, [createdScope]: true }));
      // Focus the new shell only if the user is still viewing its project.
      if (stateRef.current.scopeKey === createdScope || stateRef.current.scopeKey === requestedScope) {
        requestFocus(terminal.terminalId);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The terminal could not start.");
    } finally {
      setCreatingScopes((current) => {
        if (!current.has(requestedScope)) return current;
        const next = new Set(current);
        next.delete(requestedScope);
        return next;
      });
    }
  }, [requestFocus]);

  const toggle = React.useCallback(() => {
    const { ready: isReady, open: isOpen, scopeKey: currentScope, scopedTerminals: current, activeTerminalId: activeId } = stateRef.current;
    if (!isReady) return;
    if (isOpen) {
      setOpenByScope((prev) => ({ ...prev, [currentScope]: false }));
      return;
    }
    if (!current.length) {
      void createTerminal();
      return;
    }
    setOpenByScope((prev) => ({ ...prev, [currentScope]: true }));
    requestFocus(activeId ?? current[current.length - 1]?.terminalId);
  }, [createTerminal, requestFocus]);

  // Ctrl+` opens and hides the panel, as in Codex. By the physical key: in a
  // Russian layout the same key types "ё". Captured before xterm sees it.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== "Backquote" || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [toggle]);

  // A tab closes when its shell ends (exit, Ctrl+D) or the User closes it;
  // the last one in a project closing hides only that project's panel.
  const removeTerminal = React.useCallback((terminalId: string) => {
    const { allTerminals: current, openByScope: currentOpen, activeByScope: currentActive } = stateRef.current;
    if (!current.some((terminal) => terminal.terminalId === terminalId)) return;
    const next = removeTerminalFromScopes(current, terminalId, currentOpen, currentActive);
    stateRef.current = { ...stateRef.current, allTerminals: next.terminals, openByScope: next.openByScope, activeByScope: next.activeByScope };
    setAllTerminals(next.terminals);
    setOpenByScope(next.openByScope);
    setActiveByScope(next.activeByScope);
  }, []);

  // A shell that ends (exit, Ctrl+D), shown or not, closes its tab.
  React.useEffect(() => terminalPort.onExit(removeTerminal), [removeTerminal]);

  const closeTerminal = React.useCallback((terminalId: string) => {
    removeTerminal(terminalId);
    void window.consensus.killTerminal(terminalId).catch(() => undefined);
  }, [removeTerminal]);

  const restart = React.useCallback(() => {
    setRestarting(true);
    void window.consensus.restartTerminals()
      .then((result) => {
        applyList(result.terminals);
        return terminalPort.connect();
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "The terminal could not restart.");
      })
      .finally(() => setRestarting(false));
  }, [applyList]);

  const setHeight = React.useCallback((next: number) => {
    const clamped = Math.max(TERMINAL_PANEL_MIN_HEIGHT, Math.round(next));
    setHeightState(clamped);
    window.localStorage.setItem(HEIGHT_STORAGE_KEY, String(clamped));
  }, []);

  return {
    open,
    scope: ready && restored ? scopeKey : undefined,
    terminals: scopedTerminals,
    allTerminals,
    activeTerminalId,
    height,
    focusRequest,
    creating,
    restarting,
    pageVisible,
    toggle,
    close: () => setOpenByScope((prev) => ({ ...prev, [stateRef.current.scopeKey]: false })),
    newTerminal: () => void createTerminal(),
    newTerminalIn: (repoPath, folder) => void createTerminal({ repoPath, folder }),
    selectTerminal: (terminalId) => {
      setActiveByScope((prev) => ({ ...prev, [stateRef.current.scopeKey]: terminalId }));
      requestFocus(terminalId);
    },
    closeTerminal,
    typeIntoActive: (text) => {
      if (!activeTerminalId || !text) return;
      terminalPort.send({ type: "input", terminalId: activeTerminalId, data: text });
      requestFocus(activeTerminalId);
    },
    restart,
    setHeight
  };
}

/** Normalizes the active chat's project folder the same way main normalizes
 *  each terminal's `workspaceRoot`. Uses the last resolved target immediately
 *  to avoid flicker, while always re-checking in the background in case a
 *  project symlink was retargeted. */
function useWorkspaceRoot(repoPath: string | undefined): string | null {
  const key = repoPath?.trim() || "";
  const [resolved, setResolved] = React.useState<{ key: string; root: string | null }>(() => ({
    key,
    root: !key ? null : (resolvedWorkspaceRoots.has(key) ? resolvedWorkspaceRoots.get(key)! : key)
  }));

  React.useEffect(() => {
    if (!key) {
      setResolved({ key: "", root: null });
      return undefined;
    }
    let cancelled = false;
    void window.consensus.terminalWorkspaceRoot(key)
      .then((root) => {
        resolvedWorkspaceRoots.set(key, root);
        if (!cancelled) {
          setResolved((current) => (current.key === key && current.root === root ? current : { key, root }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolved((current) => (current.key === key && current.root === key ? current : { key, root: key }));
        }
      });
    return () => { cancelled = true; };
  }, [key]);

  if (!key) return null;
  if (resolvedWorkspaceRoots.has(key)) return resolvedWorkspaceRoots.get(key)!;
  return resolved.key === key ? resolved.root : key;
}

function readStoredHeight(): number {
  const stored = Number(window.localStorage.getItem(HEIGHT_STORAGE_KEY));
  return Number.isFinite(stored) && stored >= TERMINAL_PANEL_MIN_HEIGHT ? stored : TERMINAL_PANEL_DEFAULT_HEIGHT;
}

function readStoredRecord<T>(key: string, valid: (value: unknown) => value is T): Record<string, T> {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, T> = {};
    for (const [entryKey, entryValue] of Object.entries(parsed)) {
      if (valid(entryValue)) result[entryKey] = entryValue;
    }
    return result;
  } catch {
    return {};
  }
}
