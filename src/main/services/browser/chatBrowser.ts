import type { BrowserPreferences, BrowserTabState } from "../../../shared/browser";
import type { DevServers } from "./devServers";
import type { PageControl } from "./pageControl";
import type { PageTab } from "./pageTab";

/** A card's picture of a page: twice as wide as the card. */
export const CARD_PICTURE = { width: 720, quality: 70 } as const;

/** A page a member opened in the chat's browser on another device. */
export interface PageElsewhere {
  id: string;
  url: string;
  title: string;
  device: string;
  /** Whether the device is there now. */
  connected: boolean;
  front: boolean;
}

/** The browser of a chat as its members' tools use it: this computer's, or
 *  the machine's a member works on. */
export interface ChatBrowser {
  readonly devServers: DevServers;
  preferences(): Pick<BrowserPreferences, "membersMayUse" | "allowedSites">;
  /** The folder a chat works in: its project, else the chat's own. */
  projectRoot(conversationId: string): Promise<string>;
  /** The chat's own folder, which goes with it. */
  chatFolder(conversationId: string): string;
  tabs(conversationId: string): readonly PageTab[];
  /** What User sees in the chat's browser beside `tabs`, and a member here cannot use. Never a page she opened herself. */
  elsewhere(conversationId: string): readonly PageElsewhere[];
  /** The one in front, or was last. */
  activeTab(conversationId: string): PageTab | undefined;
  /** Whether a page the User opened is in front of her now. */
  showsUsersPage(conversationId: string): boolean;
  /** `opener`: the member it is of; without one it is the User's. */
  addTab(conversationId: string, url: string, options?: { background?: boolean; opener?: string }): PageTab;
  selectTab(conversationId: string, tabId: string): void;
  closeTab(conversationId: string, tabId: string): void;
  openerOf(tabId: string): string | undefined;
  setOpener(tabId: string, member: string): void;
  control(tab: PageTab): PageControl;
  /** A member opened a page in this tab: the chat's panel comes up with it. */
  showPanel(conversationId: string, tabId: string): void;
  /** The page as its card in the chat shows it. `shown`: the address the card
   *  names and which of the tab's pages that was. */
  keepPicture(conversationId: string, tab: PageTab, shown: { url: string; page: number }): Promise<void>;
}

export interface ListedTab {
  readonly id: string;
  state(): BrowserTabState;
}

export interface ChatTabList<Tab> {
  tabs: Tab[];
  activeTabId?: string;
}

/** Which tabs each chat has, which one is in front, and who opened them. */
export class ChatTabs<Tab extends ListedTab> {
  private readonly chats = new Map<string, ChatTabList<Tab>>();
  /** Tabs members opened, each with whose it is; the others are the User's. */
  private readonly openers = new Map<string, string>();
  /** A window a page opened, by its tab: the tab with that page. */
  private readonly windows = new Map<string, string>();

  constructor(private readonly restore: (conversationId: string) => ChatTabList<Tab>) {}

  of(conversationId: string): ChatTabList<Tab> {
    let chat = this.chats.get(conversationId);
    if (!chat) this.chats.set(conversationId, chat = this.restore(conversationId));
    return chat;
  }

  /** Whether the chat was opened here, and not deleted since. */
  has(conversationId: string): boolean {
    return this.chats.has(conversationId);
  }

  entries(): Array<[string, ChatTabList<Tab>]> {
    return [...this.chats];
  }

  active(conversationId: string): Tab | undefined {
    const { tabs, activeTabId } = this.of(conversationId);
    return tabs.find((tab) => tab.id === activeTabId);
  }

  showsUsersPage(conversationId: string): boolean {
    const front = this.active(conversationId);
    return Boolean(front?.state().url) && !this.openers.has(front!.id);
  }

  /** Beside the one in front, and in front of it unless in the background. */
  add(conversationId: string, tab: Tab, { background, opener, windowOf }: { background?: boolean; opener?: string; windowOf?: string } = {}): void {
    const chat = this.of(conversationId);
    const at = chat.tabs.findIndex((item) => item.id === chat.activeTabId);
    chat.tabs.splice(at + 1, 0, tab);
    if (!background || !chat.activeTabId) chat.activeTabId = tab.id;
    if (opener) this.openers.set(tab.id, opener);
    if (windowOf) this.windows.set(tab.id, windowOf);
  }

  select(conversationId: string, tabId: string): boolean {
    const chat = this.of(conversationId);
    if (!chat.tabs.some((tab) => tab.id === tabId)) return false;
    chat.activeTabId = tabId;
    return true;
  }

  remove(conversationId: string, tabId: string): Tab | undefined {
    const chat = this.of(conversationId);
    const at = chat.tabs.findIndex((tab) => tab.id === tabId);
    if (at < 0) return undefined;
    const [tab] = chat.tabs.splice(at, 1);
    if (chat.activeTabId === tabId) {
      const page = this.windowOf(tabId);
      chat.activeTabId = (chat.tabs.find(({ id }) => id === page) ?? chat.tabs[at] ?? chat.tabs[at - 1])?.id;
    }
    this.openers.delete(tabId);
    this.windows.delete(tabId);
    return tab;
  }

  forget(conversationId: string): Tab[] {
    const tabs = this.chats.get(conversationId)?.tabs ?? [];
    for (const { id } of tabs) {
      this.openers.delete(id);
      this.windows.delete(id);
    }
    this.chats.delete(conversationId);
    return tabs;
  }

  openerOf(tabId: string): string | undefined {
    return this.openers.get(tabId);
  }

  setOpener(tabId: string, member: string): void {
    this.openers.set(tabId, member);
  }

  windowOf(tabId: string): string | undefined {
    return this.windows.get(tabId);
  }
}
