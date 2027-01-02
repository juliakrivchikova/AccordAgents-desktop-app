import type { PaperTab } from "../../shared/types";

/** One window of papers. */
export interface TabsWindow {
  id: number;
  tabs: readonly PaperTab[];
  active?: string;
}

/** Where a tab stood before it was taken out. */
export interface TabSeat {
  window: number;
  index: number;
}

/** Which papers stand in which window (desktopApp/papers/paperWindows.ts). A paper stands in one of them at most. */
export class PaperTabs {
  /** The one used last goes first. */
  private windows: TabsWindow[] = [];

  add(id: number): void {
    this.windows = [{ id, tabs: [] }, ...this.windows];
  }

  /** The window is gone, with its tabs. */
  remove(id: number): void {
    this.windows = this.windows.filter((window) => window.id !== id);
  }

  used(id: number): void {
    const window = this.window(id);
    if (window) this.windows = [window, ...this.windows.filter((other) => other !== window)];
  }

  all(): readonly TabsWindow[] {
    return this.windows;
  }

  window(id: number): TabsWindow | undefined {
    return this.windows.find((window) => window.id === id);
  }

  holding(artifactId: string): TabsWindow | undefined {
    return this.windows.find(({ tabs }) => tabs.some((tab) => tab.artifactId === artifactId));
  }

  papers(): string[] {
    return this.windows.flatMap(({ tabs }) => tabs.map(({ artifactId }) => artifactId));
  }

  /** Shows it there. `index`: none, after them all. */
  put(id: number, tab: PaperTab, index?: number): void {
    this.take(tab.artifactId);
    this.change(id, ({ tabs }) => ({ tabs: [...tabs.slice(0, index ?? tabs.length), tab, ...tabs.slice(index ?? tabs.length)], active: tab.artifactId }));
  }

  /** Its neighbour is shown instead: the next one, or the one before it. The link it was opened by is followed already. */
  take(artifactId: string): { tab: PaperTab; seat: TabSeat } | undefined {
    const window = this.holding(artifactId);
    if (!window) return undefined;
    const index = window.tabs.findIndex((tab) => tab.artifactId === artifactId);
    const left = window.tabs.filter((_, at) => at !== index);
    this.change(window.id, ({ active }) => ({ tabs: left, active: active === artifactId ? (left[index] ?? left[index - 1])?.artifactId : active }));
    const { focus: _followed, ...tab } = window.tabs[index]!;
    return { tab, seat: { window: window.id, index } };
  }

  select(artifactId: string): void {
    const window = this.holding(artifactId);
    if (window) this.change(window.id, () => ({ active: artifactId }));
  }

  /** `index`: its place among them once it stands there. */
  order(artifactId: string, index: number): void {
    const window = this.holding(artifactId);
    const tab = window?.tabs.find((one) => one.artifactId === artifactId);
    if (!window || !tab) return;
    const others = window.tabs.filter((other) => other !== tab);
    this.change(window.id, () => ({ tabs: [...others.slice(0, index), tab, ...others.slice(index)] }));
  }

  /** What is known of a tab now. */
  update(artifactId: string, next: Partial<Pick<PaperTab, "name" | "focus">>): void {
    const window = this.holding(artifactId);
    if (window) this.change(window.id, ({ tabs }) => ({ tabs: tabs.map((tab) => (tab.artifactId === artifactId ? { ...tab, ...next } : tab)) }));
  }

  private change(id: number, next: (window: TabsWindow) => Partial<TabsWindow>): void {
    this.windows = this.windows.map((window) => (window.id === id ? { ...window, ...next(window) } : window));
  }
}
