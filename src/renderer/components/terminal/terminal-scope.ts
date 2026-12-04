import { terminalWorkspaceKey, terminalWorkspaceMatches, type TerminalSummary } from "../../../shared/terminal";

export interface TerminalScopeState {
  openByScope: Record<string, boolean>;
  activeByScope: Record<string, string>;
}

/** Terminals belonging to the given project folder (or to "no project" when null). */
export function terminalsForWorkspace(
  terminals: readonly TerminalSummary[],
  workspaceRoot: string | null
): TerminalSummary[] {
  return terminals.filter((terminal) => terminalWorkspaceMatches(terminal.workspaceRoot, workspaceRoot));
}

/** Selected tab for one project: the remembered tab if it still exists there,
 *  otherwise the project's newest tab. */
export function resolveActiveTerminalId(
  scopedTerminals: readonly TerminalSummary[],
  preferredId: string | undefined
): string | undefined {
  if (preferredId && scopedTerminals.some((terminal) => terminal.terminalId === preferredId)) {
    return preferredId;
  }
  return scopedTerminals[scopedTerminals.length - 1]?.terminalId;
}

/** Drops scopes that no longer have live terminals and fixes stale active tab
 *  pointers after a list refresh or window reload. */
export function pruneTerminalScopeState(
  terminals: readonly TerminalSummary[],
  openByScope: Readonly<Record<string, boolean>>,
  activeByScope: Readonly<Record<string, string>>
): TerminalScopeState {
  const byScope = groupByScope(terminals);
  const nextOpen: Record<string, boolean> = {};
  const nextActive: Record<string, string> = {};
  for (const [scopeKey, list] of byScope) {
    if (openByScope[scopeKey]) nextOpen[scopeKey] = true;
    const active = resolveActiveTerminalId(list, activeByScope[scopeKey]);
    if (active) nextActive[scopeKey] = active;
  }
  return { openByScope: nextOpen, activeByScope: nextActive };
}

/** Removes one closed or exited terminal, picking its neighbor inside the same
 *  project and hiding only that project when its last tab closes. */
export function removeTerminalFromScopes(
  terminals: readonly TerminalSummary[],
  terminalId: string,
  openByScope: Readonly<Record<string, boolean>>,
  activeByScope: Readonly<Record<string, string>>
): TerminalScopeState & { terminals: TerminalSummary[] } {
  const target = terminals.find((terminal) => terminal.terminalId === terminalId);
  if (!target) {
    return {
      terminals: [...terminals],
      openByScope: { ...openByScope },
      activeByScope: { ...activeByScope }
    };
  }
  const scopeKey = terminalWorkspaceKey(target.workspaceRoot);
  const scopeBefore = terminals.filter((terminal) => terminalWorkspaceKey(terminal.workspaceRoot) === scopeKey);
  const removedIndex = scopeBefore.findIndex((terminal) => terminal.terminalId === terminalId);
  const nextTerminals = terminals.filter((terminal) => terminal.terminalId !== terminalId);
  const scopeAfter = scopeBefore.filter((terminal) => terminal.terminalId !== terminalId);
  const nextOpen: Record<string, boolean> = { ...openByScope };
  const nextActive: Record<string, string> = { ...activeByScope };
  if (!scopeAfter.length) {
    delete nextOpen[scopeKey];
    delete nextActive[scopeKey];
  } else if (nextActive[scopeKey] === terminalId || !scopeAfter.some((terminal) => terminal.terminalId === nextActive[scopeKey])) {
    const neighbor = scopeAfter[removedIndex] ?? scopeAfter[removedIndex - 1];
    if (neighbor) nextActive[scopeKey] = neighbor.terminalId;
    else delete nextActive[scopeKey];
  }
  return { terminals: nextTerminals, openByScope: nextOpen, activeByScope: nextActive };
}

function groupByScope(terminals: readonly TerminalSummary[]): Map<string, TerminalSummary[]> {
  const grouped = new Map<string, TerminalSummary[]>();
  for (const terminal of terminals) {
    const key = terminalWorkspaceKey(terminal.workspaceRoot);
    const list = grouped.get(key);
    if (list) list.push(terminal);
    else grouped.set(key, [terminal]);
  }
  return grouped;
}
