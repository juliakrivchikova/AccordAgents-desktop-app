import { forgetPanelReturn, forgetPanelVisits, hasPanelVisit, rememberPanelVisit, resetPanelVisitsForTests, takePanelVisit } from "./chat-panel-back";

/**
 * What each chat keeps open in its right-hand slot on this device: either the
 * chat right panel (members, one member's session, an Accord, a task, or a
 * classic thread) or the side panel (artifacts list/document, or a local
 * file). Storing both in one per-chat slot keeps them mutually exclusive
 * across chat switches, reloads and app restarts without a 1-frame flash or
 * false slide animation.
 */

export const CHAT_RIGHT_PANEL_STORAGE_KEY = "accordagents.chatRightPanel.v1";
/** Chats remembered in localStorage; the oldest accessed go first. */
export const CHAT_RIGHT_PANEL_MAX = 200;

export type ChatSlotPanel =
  | { kind: "members" }
  | { kind: "member"; participantId: string }
  | { kind: "accord"; launchId: string }
  | { kind: "task"; taskId: string }
  | { kind: "thread"; rootId: string }
  | { kind: "artifacts"; selectedId?: string }
  | { kind: "file"; path: string; displayTitle?: string; line?: number; column?: number; returnThreadRootId?: string; changesOf?: string; /** See PanelFileTarget. */ press?: number }
  /** The files a member's reply changed, one under another (its card's Review). */
  | { kind: "changes"; messageId: string; returnThreadRootId?: string }
  /** The chat's project folder as a tree; `path` is a file opened from it, shown in its place. */
  | { kind: "project"; path?: string; line?: number; column?: number }
  /** The chat's browser; its tabs live in the main process (shared/browser.ts). */
  | { kind: "browser" };

export type ChatRightSlotPanel = Extract<ChatSlotPanel, { kind: "members" | "member" | "accord" | "task" | "thread" }>;

export function isChatRightPanelKind(panel: ChatSlotPanel): panel is ChatRightSlotPanel {
  return (
    panel.kind === "members" ||
    panel.kind === "member" ||
    panel.kind === "accord" ||
    panel.kind === "task" ||
    panel.kind === "thread"
  );
}

export function isArtifactsSlotKind(
  panel: ChatSlotPanel
): panel is Exclude<ChatSlotPanel, ChatRightSlotPanel> {
  return !isChatRightPanelKind(panel);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function parsePersistedPanel(value: unknown): ChatSlotPanel | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case "members":
      return { kind: "members" };
    case "member": {
      const participantId = nonEmptyString(record.participantId);
      return participantId ? { kind: "member", participantId } : undefined;
    }
    case "accord": {
      const launchId = nonEmptyString(record.launchId);
      return launchId ? { kind: "accord", launchId } : undefined;
    }
    case "task": {
      const taskId = nonEmptyString(record.taskId);
      return taskId ? { kind: "task", taskId } : undefined;
    }
    case "thread": {
      const rootId = nonEmptyString(record.rootId);
      return rootId ? { kind: "thread", rootId } : undefined;
    }
    case "artifacts": {
      const selectedId = nonEmptyString(record.selectedId);
      return selectedId ? { kind: "artifacts", selectedId } : { kind: "artifacts" };
    }
    case "file": {
      const path = nonEmptyString(record.path);
      if (!path) return undefined;
      const displayTitle = nonEmptyString(record.displayTitle);
      const line = positiveInt(record.line);
      const column = positiveInt(record.column);
      const returnThreadRootId = nonEmptyString(record.returnThreadRootId);
      const changesOf = nonEmptyString(record.changesOf);
      return {
        kind: "file",
        path,
        ...(displayTitle ? { displayTitle } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
        ...(returnThreadRootId ? { returnThreadRootId } : {}),
        ...(changesOf ? { changesOf } : {})
      };
    }
    case "project": {
      const path = nonEmptyString(record.path);
      const line = path ? positiveInt(record.line) : undefined;
      const column = path ? positiveInt(record.column) : undefined;
      return {
        kind: "project",
        ...(path ? { path } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {})
      };
    }
    case "browser":
      return { kind: "browser" };
    case "changes": {
      const messageId = nonEmptyString(record.messageId);
      const returnThreadRootId = nonEmptyString(record.returnThreadRootId);
      return messageId ? { kind: "changes", messageId, ...(returnThreadRootId ? { returnThreadRootId } : {}) } : undefined;
    }
    default:
      return undefined;
  }
}

export function parseStoredChatPanels(raw: string | null): Map<string, ChatSlotPanel> {
  const result = new Map<string, ChatSlotPanel>();
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const entries: Array<[unknown, unknown]> = Array.isArray(parsed)
      ? parsed.filter((item): item is [unknown, unknown] => Array.isArray(item) && item.length === 2)
      : parsed && typeof parsed === "object"
        ? Object.entries(parsed as Record<string, unknown>)
        : [];
    for (const [key, value] of entries) {
      const conversationId = nonEmptyString(key);
      if (!conversationId) continue;
      const panel = parsePersistedPanel(value);
      if (!panel) continue;
      result.delete(conversationId);
      result.set(conversationId, panel);
    }
    trimMapToMax(result, CHAT_RIGHT_PANEL_MAX);
  } catch {
    return new Map();
  }
  return result;
}

export function serializeStoredChatPanels(entries: ReadonlyMap<string, ChatSlotPanel>): string {
  return JSON.stringify(Array.from(entries.entries()).slice(-CHAT_RIGHT_PANEL_MAX));
}

function trimMapToMax<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

function samePanel(left: ChatSlotPanel | undefined, right: ChatSlotPanel | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;
  switch (left.kind) {
    case "members":
    case "browser":
      return true;
    case "member":
      return right.kind === "member" && left.participantId === right.participantId;
    case "accord":
      return right.kind === "accord" && left.launchId === right.launchId;
    case "task":
      return right.kind === "task" && left.taskId === right.taskId;
    case "thread":
      return right.kind === "thread" && left.rootId === right.rootId;
    case "artifacts":
      return right.kind === "artifacts" && left.selectedId === right.selectedId;
    case "file":
      return (
        right.kind === "file" &&
        left.path === right.path &&
        left.displayTitle === right.displayTitle &&
        left.line === right.line &&
        left.column === right.column &&
        left.returnThreadRootId === right.returnThreadRootId &&
        left.changesOf === right.changesOf &&
        left.press === right.press
      );
    case "changes":
      return right.kind === "changes" && left.messageId === right.messageId && left.returnThreadRootId === right.returnThreadRootId;
    case "project":
      return right.kind === "project" && left.path === right.path && left.line === right.line && left.column === right.column;
  }
}

function readRawStorage(): string | null {
  try {
    return globalThis.localStorage?.getItem(CHAT_RIGHT_PANEL_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeRawStorage(serialized: string): boolean {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(CHAT_RIGHT_PANEL_STORAGE_KEY, serialized);
    return true;
  } catch {
    // Full or blocked storage only forgets the choice after a restart.
    return false;
  }
}

let cachedRaw: string | null | undefined;
let cachedPersisted: Map<string, ChatSlotPanel> | undefined;
/** Last selected artifact per chat in this window so closing and reopening the
 *  Artifacts button returns to the same document (cleared by Back to list). */
const lastArtifactIdByConversation = new Map<string, string>();
const listeners = new Set<() => void>();

function loadPersisted(): Map<string, ChatSlotPanel> {
  const raw = readRawStorage();
  if (cachedPersisted && raw === cachedRaw) {
    return cachedPersisted;
  }
  cachedRaw = raw;
  cachedPersisted = parseStoredChatPanels(raw);
  return cachedPersisted;
}

function persistMap(map: Map<string, ChatSlotPanel>): void {
  trimMapToMax(map, CHAT_RIGHT_PANEL_MAX);
  const serialized = serializeStoredChatPanels(map);
  cachedPersisted = map;
  cachedRaw = writeRawStorage(serialized) ? serialized : readRawStorage();
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getChatSlotPanel(conversationId: string | undefined): ChatSlotPanel | undefined {
  return conversationId ? loadPersisted().get(conversationId) : undefined;
}

/** The place a panel is, whatever line or title it is opened at: opening it
 *  again is no step for Back. */
function panelPlace(panel: ChatSlotPanel): string {
  switch (panel.kind) {
    case "members":
    case "browser":
      return panel.kind;
    case "member":
      return `member:${panel.participantId}`;
    case "accord":
      return `accord:${panel.launchId}`;
    case "task":
      return `task:${panel.taskId}`;
    case "thread":
      return `thread:${panel.rootId}`;
    case "artifacts":
      return `artifacts:${panel.selectedId ?? ""}`;
    case "file":
      return `file:${panel.changesOf ?? ""}:${panel.path}`;
    case "changes":
      return `changes:${panel.messageId}`;
    case "project":
      return `project:${panel.path ?? ""}`;
  }
}

/** Shows a panel in the chat's slot. The panel it takes the place of is what
 *  Back returns to, unless this one `replaces` it (the next file of the same
 *  changes). Without a panel the slot closes, and Back starts anew. */
export function setChatSlotPanel(
  conversationId: string | undefined,
  panel: ChatSlotPanel | undefined,
  options: { replaces?: boolean } = {}
): void {
  if (!conversationId) return;
  const persisted = loadPersisted();
  const previous = persisted.get(conversationId);
  if (!panel) {
    forgetPanelVisits(conversationId);
    if (!persisted.delete(conversationId)) return;
    persistMap(persisted);
    notify();
    return;
  }
  if (samePanel(previous, panel)) return;
  forgetPanelReturn(conversationId);
  if (previous && !options.replaces && panelPlace(previous) !== panelPlace(panel)) rememberPanelVisit(conversationId, previous);
  showInSlot(persisted, conversationId, panel);
}

function showInSlot(persisted: Map<string, ChatSlotPanel>, conversationId: string, panel: ChatSlotPanel): void {
  // Move to the end so recently touched chats stay within the LRU cap.
  persisted.delete(conversationId);
  persisted.set(conversationId, panel);
  persistMap(persisted);
  notify();
}

/** The panels shown before that Back can return to: those the chat's view
 *  shows (`accepts`), and never the one already on screen. */
function returnable(conversationId: string, accepts: (panel: ChatSlotPanel) => boolean): (panel: ChatSlotPanel) => boolean {
  const current = getChatSlotPanel(conversationId);
  return (panel) => accepts(panel) && (!current || panelPlace(panel) !== panelPlace(current));
}

export function chatSlotHasBack(conversationId: string, accepts: (panel: ChatSlotPanel) => boolean): boolean {
  return hasPanelVisit(conversationId, returnable(conversationId, accepts));
}

/** Back in the chat's slot: the panel shown before this one, else `above` (its list). */
export function backChatSlotPanel(conversationId: string, accepts: (panel: ChatSlotPanel) => boolean, above: ChatSlotPanel | undefined): void {
  const panel = takePanelVisit(conversationId, returnable(conversationId, accepts)) ?? above;
  if (!panel) return;
  if (panel.kind === "artifacts") setLastSelectedArtifactId(conversationId, panel.selectedId);
  showInSlot(loadPersisted(), conversationId, panel);
}

export function closeChatSlotPanelIf(
  conversationId: string | undefined,
  predicate: (panel: ChatSlotPanel) => boolean
): void {
  if (!conversationId) return;
  const current = getChatSlotPanel(conversationId);
  if (current && predicate(current)) {
    setChatSlotPanel(conversationId, undefined);
  }
}

export function clearChatSlotPanel(conversationId: string | undefined): void {
  if (conversationId) {
    lastArtifactIdByConversation.delete(conversationId);
  }
  setChatSlotPanel(conversationId, undefined);
}

/** Refreshes LRU recency when a chat with a saved panel is visited. */
export function touchChatSlotPanel(conversationId: string | undefined): void {
  if (!conversationId) return;
  const persisted = loadPersisted();
  const existing = persisted.get(conversationId);
  if (!existing || Array.from(persisted.keys()).pop() === conversationId) return;
  persisted.delete(conversationId);
  persisted.set(conversationId, existing);
  persistMap(persisted);
}

export function getLastSelectedArtifactId(conversationId: string | undefined): string | undefined {
  return conversationId ? lastArtifactIdByConversation.get(conversationId) : undefined;
}

export function setLastSelectedArtifactId(conversationId: string | undefined, artifactId: string | undefined): void {
  if (!conversationId) return;
  if (artifactId) {
    lastArtifactIdByConversation.delete(conversationId);
    lastArtifactIdByConversation.set(conversationId, artifactId);
    trimMapToMax(lastArtifactIdByConversation, CHAT_RIGHT_PANEL_MAX);
  } else {
    lastArtifactIdByConversation.delete(conversationId);
  }
}

export function subscribeChatSlotPanels(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests: forget cached storage and what this window remembers, as a restart does. */
export function resetChatSlotPanelStoreForTests(): void {
  cachedRaw = undefined;
  cachedPersisted = undefined;
  lastArtifactIdByConversation.clear();
  resetPanelVisitsForTests();
  notify();
}
