import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { browserSiteFromInput, DEFAULT_BROWSER_PREFERENCES, isBrowserPageUrl, type BrowserPreferences } from "../../../shared/browser";
import { isRecord } from "../../../shared/stableJson";
import { refuseWhenDataGone, refuseWhenDataGoneSync } from "../databaseFileGuard";

export interface StoredTab {
  id: string;
  url: string;
  title: string;
  /** Of a machine's tab, on both sides: MachineBrowserTab.openedAt. */
  openedAt?: number;
  /** The same: MachineBrowserTab.membersPage. */
  membersPage?: boolean;
}

/** One of a machine's Chrome. */
export interface StoredMachineTab extends StoredTab {
  machineId: string;
  /** What the machine, away since, was not told of yet: the tab itself, or only its new address. */
  untold?: "tab" | "address";
}

export interface StoredChatTabs {
  tabs: StoredTab[];
  /** Apart from the others, so an app from before leaves them alone. */
  machineTabs?: Array<StoredMachineTab & { /** Its place among them. */ at: number }>;
  activeTabId?: string;
}

/** What is kept here of the tabs of machines. */
export interface MachineTabStore {
  /** The chats that have some of this machine. */
  chatsWith(machineId: string): string[];
  // Those the User closed that their machine may still have: it was away.
  add(machineId: string, tabId: string): void;
  has(machineId: string, tabId: string): boolean;
  /** The machine has only these now. */
  keepOnly(machineId: string, tabIds: readonly string[]): void;
}

const SAVE_DELAY_MS = 500;

function storedPreferences(value: unknown): BrowserPreferences {
  const saved = isRecord(value) ? value : {};
  const flag = (key: "keepCookies" | "membersMayUse"): boolean => typeof saved[key] === "boolean" ? saved[key] : DEFAULT_BROWSER_PREFERENCES[key];
  return {
    ...(saved.linkTarget === "pane" || saved.linkTarget === "browser" ? { linkTarget: saved.linkTarget } : {}),
    keepCookies: flag("keepCookies"),
    membersMayUse: flag("membersMayUse"),
    allowedSites: Array.isArray(saved.allowedSites)
      ? [...new Set(saved.allowedSites.flatMap((site) => (typeof site === "string" && browserSiteFromInput(site)) || []))] : []
  };
}

function storedTab(value: unknown): StoredTab | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.url !== "string" || value.url !== "" && !isBrowserPageUrl(value.url)) return undefined;
  const { id, url, title, openedAt, membersPage } = value;
  return { id, url, title: typeof title === "string" ? title : "", ...(typeof openedAt === "number" ? { openedAt } : {}), ...(membersPage === true ? { membersPage } : {}) };
}

function storedChat(value: unknown): StoredChatTabs | undefined {
  if (!isRecord(value)) return undefined;
  const items = (list: unknown): unknown[] => Array.isArray(list) ? list : [];
  const tabs = items(value.tabs).flatMap((item) => storedTab(item) ?? []);
  const machineTabs = items(value.machineTabs).flatMap((item): NonNullable<StoredChatTabs["machineTabs"]> => {
    const tab = storedTab(item);
    if (!tab) return [];
    const { machineId, at, untold } = item as Record<string, unknown>;
    return typeof machineId === "string" && typeof at === "number"
      ? [{ ...tab, machineId, at, ...(untold === "tab" || untold === "address" ? { untold } : {}) }] : [];
  });
  if (tabs.length === 0 && machineTabs.length === 0) return undefined;
  return { tabs, ...(machineTabs.length ? { machineTabs } : {}), ...(typeof value.activeTabId === "string" ? { activeTabId: value.activeTabId } : {}) };
}

function storedClosings(value: unknown): Map<string, Set<string>> {
  return new Map(Object.entries(isRecord(value) ? value : {}).flatMap(([machineId, ids]) =>
    Array.isArray(ids) ? [[machineId, new Set(ids.filter((id): id is string => typeof id === "string"))] as const] : []));
}

/** What the browser keeps on this computer between starts: its settings,
 *  each chat's tabs, and the pictures its cards in the chat show. */
export class BrowserStore implements MachineTabStore {
  preferences: BrowserPreferences;
  readonly chats: Map<string, StoredChatTabs>;
  /** Chats whose panel is to come up, until the window took them, each with the tab it is for. */
  readonly shows: Map<string, string | undefined>;
  private readonly closings: Map<string, Set<string>>;
  private saving?: NodeJS.Timeout;

  constructor(private readonly dir: string, private readonly log: (event: string, payload: Record<string, unknown>) => void) {
    const saved = this.read();
    this.preferences = storedPreferences(saved.preferences);
    this.chats = new Map(Object.entries(isRecord(saved.chats) ? saved.chats : {}).flatMap(([id, value]) => {
      const chat = storedChat(value);
      return chat ? [[id, chat] as const] : [];
    }));
    this.shows = new Map((Array.isArray(saved.shows) ? saved.shows : []).flatMap((show) =>
      isRecord(show) && typeof show.conversationId === "string" ? [[show.conversationId, typeof show.tabId === "string" ? show.tabId : undefined] as const] : []));
    this.closings = storedClosings(saved.closings);
  }

  chatsWith(machineId: string): string[] {
    return [...this.chats].filter(([, { machineTabs }]) => machineTabs?.some((tab) => tab.machineId === machineId)).map(([id]) => id);
  }

  add(machineId: string, tabId: string): void {
    this.closings.set(machineId, (this.closings.get(machineId) ?? new Set<string>()).add(tabId));
    this.save();
  }

  has(machineId: string, tabId: string): boolean {
    return this.closings.get(machineId)?.has(tabId) === true;
  }

  keepOnly(machineId: string, tabIds: readonly string[]): void {
    const own = this.closings.get(machineId);
    if (!own) return;
    for (const id of own) if (!tabIds.includes(id)) own.delete(id);
    if (own.size === 0) this.closings.delete(machineId);
    this.save();
  }

  save(): void {
    this.saving ??= setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  /** Writes what is waiting, at once (the app is quitting). */
  flush(): void {
    if (!this.saving) return;
    clearTimeout(this.saving);
    this.saving = undefined;
    try {
      refuseWhenDataGoneSync(this.file);
      mkdirSync(this.dir, { recursive: true });
      const temporary = `${this.file}.tmp`;
      writeFileSync(temporary, JSON.stringify({
        preferences: this.preferences, chats: Object.fromEntries(this.chats), ...(this.shows.size ? { shows: [...this.shows].map(([conversationId, tabId]) => ({ conversationId, tabId })) } : {}),
        ...(this.closings.size ? { closings: Object.fromEntries([...this.closings].map(([machineId, ids]) => [machineId, [...ids]])) } : {})
      }));
      renameSync(temporary, this.file);
    } catch (error) {
      this.log("browser.state-not-saved", { message: (error as Error).message });
    }
  }

  async savePicture(conversationId: string, url: string, jpeg: Buffer): Promise<void> {
    const file = this.pictureFile(conversationId, url);
    await refuseWhenDataGone(file);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, jpeg);
  }

  async readPicture(conversationId: string, url: string): Promise<string | undefined> {
    const bytes = await readFile(this.pictureFile(conversationId, url)).catch(() => undefined);
    return bytes && `data:image/jpeg;base64,${bytes.toString("base64")}`;
  }

  async forgetChat(conversationId: string): Promise<void> {
    this.shows.delete(conversationId);
    if (this.chats.delete(conversationId)) this.save();
    await rm(this.picturesOf(conversationId), { recursive: true, force: true });
  }

  private get file(): string {
    return path.join(this.dir, "browser.json");
  }

  private read(): Record<string, unknown> {
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      return isRecord(saved) ? saved : {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log("browser.state-not-read", { message: (error as Error).message });
      return {};
    }
  }

  private picturesOf(conversationId: string): string {
    return path.join(this.dir, "pictures", hash(conversationId));
  }

  /** One picture an address: its query and its hash name the page too. */
  private pictureFile(conversationId: string, url: string): string {
    return path.join(this.picturesOf(conversationId), `${hash(url)}.jpg`);
  }
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}
