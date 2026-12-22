import type { PanelAttachmentTarget } from "../artifacts/use-artifacts";

/**
 * What each chat keeps open in its right-hand slot on this device: either the
 * chat right panel (members, one member's session, an Accord, a task, or a
 * classic thread) or the side panel (artifacts list/document, a local file, or
 * an attached image). Storing both in one per-chat slot keeps them mutually
 * exclusive across chat switches, reloads and app restarts without a 1-frame
 * flash or false slide animation.
 */

export const CHAT_RIGHT_PANEL_STORAGE_KEY = "accordagents.chatRightPanel.v1";
/** Chats remembered in localStorage; the oldest accessed go first. */
export const CHAT_RIGHT_PANEL_MAX = 200;
/** Lightweight attachment preview locators kept in memory across switches (LRU). */
export const CHAT_MEMORY_ATTACHMENTS_MAX = 20;

export type PersistedChatSlotPanel =
  | { kind: "members" }
  | { kind: "member"; participantId: string }
  | { kind: "accord"; launchId: string }
  | { kind: "task"; taskId: string }
  | { kind: "thread"; rootId: string }
  | { kind: "artifacts"; selectedId?: string }
  | { kind: "file"; path: string; displayTitle?: string; line?: number; column?: number; returnThreadRootId?: string; changesOf?: string }
  /** The files a member's reply changed, one under another (its card's Review). */
  | { kind: "changes"; messageId: string; returnThreadRootId?: string }
  /** The chat's project folder as a tree; `path` is a file opened from it, shown in its place. */
  | { kind: "project"; path?: string; line?: number; column?: number }
  /** The chat's browser; its tabs live in the main process (shared/browser.ts). */
  | { kind: "browser" };

export type StoredChatSlotPanel =
  | PersistedChatSlotPanel
  | { kind: "attachment"; target: PanelAttachmentTarget };

export type PersistedChatRightPanel = Extract<
  PersistedChatSlotPanel,
  { kind: "members" | "member" | "accord" | "task" | "thread" }
>;

export function isChatRightPanelKind(panel: StoredChatSlotPanel): panel is PersistedChatRightPanel {
  return (
    panel.kind === "members" ||
    panel.kind === "member" ||
    panel.kind === "accord" ||
    panel.kind === "task" ||
    panel.kind === "thread"
  );
}

export function isArtifactsSlotKind(
  panel: StoredChatSlotPanel
): panel is Exclude<StoredChatSlotPanel, PersistedChatRightPanel> {
  return !isChatRightPanelKind(panel);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function parsePersistedPanel(value: unknown): PersistedChatSlotPanel | undefined {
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

export function parseStoredChatPanels(raw: string | null): Map<string, PersistedChatSlotPanel> {
  const result = new Map<string, PersistedChatSlotPanel>();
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

export function serializeStoredChatPanels(entries: ReadonlyMap<string, PersistedChatSlotPanel>): string {
  return JSON.stringify(Array.from(entries.entries()).slice(-CHAT_RIGHT_PANEL_MAX));
}

function trimMapToMax<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

function samePersistedPanel(left: PersistedChatSlotPanel | undefined, right: PersistedChatSlotPanel | undefined): boolean {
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
        left.changesOf === right.changesOf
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
let cachedPersisted: Map<string, PersistedChatSlotPanel> | undefined;
/** Attached image slots kept in memory for this window only: signed preview
 *  locators stay within a bounded LRU; inline base64 data URLs are evicted on
 *  chat switch so inactive chats retain 0 base64 payloads. */
const memoryAttachments = new Map<string, Extract<StoredChatSlotPanel, { kind: "attachment" }>>();
/** Last selected artifact per chat in this window so closing and reopening the
 *  Artifacts button returns to the same document (cleared by Back to list). */
const lastArtifactIdByConversation = new Map<string, string>();
const listeners = new Set<() => void>();

function isInlineDataUrl(url: string): boolean {
  return /^data:/i.test(url.trim());
}

/** Evicts any inline base64 data URL attachment held by an inactive chat. */
function evictInactiveDataAttachments(activeConversationId: string): boolean {
  let evicted = false;
  for (const [conversationId, panel] of memoryAttachments) {
    if (conversationId !== activeConversationId && isInlineDataUrl(panel.target.dataUrl)) {
      memoryAttachments.delete(conversationId);
      evicted = true;
    }
  }
  return evicted;
}

function loadPersisted(): Map<string, PersistedChatSlotPanel> {
  const raw = readRawStorage();
  if (cachedPersisted && raw === cachedRaw) {
    return cachedPersisted;
  }
  cachedRaw = raw;
  cachedPersisted = parseStoredChatPanels(raw);
  return cachedPersisted;
}

function persistMap(map: Map<string, PersistedChatSlotPanel>): void {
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

export function getChatSlotPanel(conversationId: string | undefined): StoredChatSlotPanel | undefined {
  if (!conversationId) return undefined;
  const attachment = memoryAttachments.get(conversationId);
  if (attachment) return attachment;
  return loadPersisted().get(conversationId);
}

export function setChatSlotPanel(conversationId: string | undefined, panel: StoredChatSlotPanel | undefined): void {
  if (!conversationId) return;
  const persisted = loadPersisted();
  if (!panel) {
    const hadAttachment = memoryAttachments.delete(conversationId);
    const hadPersisted = persisted.delete(conversationId);
    if (!hadAttachment && !hadPersisted) return;
    if (hadPersisted) persistMap(persisted);
    notify();
    return;
  }
  if (panel.kind === "attachment") {
    // Drop any persisted panel this image replaces, so a restart opens closed
    // instead of reviving an older panel the User moved away from.
    const hadPersisted = persisted.delete(conversationId);
    if (hadPersisted) persistMap(persisted);
    memoryAttachments.delete(conversationId);
    memoryAttachments.set(conversationId, panel);
    trimMapToMax(memoryAttachments, CHAT_MEMORY_ATTACHMENTS_MAX);
    notify();
    return;
  }
  const hadAttachment = memoryAttachments.delete(conversationId);
  const previous = persisted.get(conversationId);
  if (!hadAttachment && samePersistedPanel(previous, panel)) {
    return;
  }
  // Move to the end so recently touched chats stay within the LRU cap.
  persisted.delete(conversationId);
  persisted.set(conversationId, panel);
  persistMap(persisted);
  notify();
}

export function closeChatSlotPanelIf(
  conversationId: string | undefined,
  predicate: (panel: StoredChatSlotPanel) => boolean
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

/** Refreshes LRU recency when a chat with a saved panel is visited and evicts
 *  inline base64 attachment payloads retained by inactive chats. */
export function touchChatSlotPanel(conversationId: string | undefined): void {
  if (!conversationId) return;
  const evicted = evictInactiveDataAttachments(conversationId);
  const existingAttachment = memoryAttachments.get(conversationId);
  if (existingAttachment) {
    memoryAttachments.delete(conversationId);
    memoryAttachments.set(conversationId, existingAttachment);
  }
  const persisted = loadPersisted();
  const existing = persisted.get(conversationId);
  if (existing) {
    let lastKey: string | undefined;
    for (const key of persisted.keys()) lastKey = key;
    if (lastKey !== conversationId) {
      persisted.delete(conversationId);
      persisted.set(conversationId, existing);
      persistMap(persisted);
    }
  }
  if (evicted) {
    notify();
  }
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

/** Tests: forget cached storage and in-memory attachments to simulate a restart. */
export function resetChatSlotPanelStoreForTests(): void {
  cachedRaw = undefined;
  cachedPersisted = undefined;
  memoryAttachments.clear();
  lastArtifactIdByConversation.clear();
  notify();
}
