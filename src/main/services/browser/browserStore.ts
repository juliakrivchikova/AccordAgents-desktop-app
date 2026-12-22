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
}

export interface StoredChatTabs {
  tabs: StoredTab[];
  activeTabId?: string;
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

function storedChat(value: unknown): StoredChatTabs | undefined {
  if (!isRecord(value) || !Array.isArray(value.tabs)) return undefined;
  const tabs = value.tabs.flatMap((tab): StoredTab[] =>
    isRecord(tab) && typeof tab.id === "string" && typeof tab.url === "string" && (tab.url === "" || isBrowserPageUrl(tab.url))
      ? [{ id: tab.id, url: tab.url, title: typeof tab.title === "string" ? tab.title : "" }] : []);
  return tabs.length > 0 ? { tabs, ...(typeof value.activeTabId === "string" ? { activeTabId: value.activeTabId } : {}) } : undefined;
}

/** What the browser keeps on this computer between starts: its settings,
 *  each chat's tabs, and the pictures its cards in the chat show. */
export class BrowserStore {
  preferences: BrowserPreferences;
  readonly chats: Map<string, StoredChatTabs>;
  private saving?: NodeJS.Timeout;

  constructor(private readonly dir: string, private readonly log: (event: string, payload: Record<string, unknown>) => void) {
    const saved = this.read();
    this.preferences = storedPreferences(saved.preferences);
    this.chats = new Map(Object.entries(isRecord(saved.chats) ? saved.chats : {}).flatMap(([id, value]) => {
      const chat = storedChat(value);
      return chat ? [[id, chat] as const] : [];
    }));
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
      writeFileSync(temporary, JSON.stringify({ preferences: this.preferences, chats: Object.fromEntries(this.chats) }));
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
