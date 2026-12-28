import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import type { ConversationSummary } from "../../../shared/types";
import {
  chatSearchShortcutAria,
  chatSearchShortcutLabel,
  isChatSearchShortcut,
  useChatSearchShortcut,
  type ShortcutKeyEvent
} from "../../app/chat-search-shortcut";
import { SIDEBAR_SECTIONS_STORAGE_KEY } from "../../app/constants";
import { DEFAULT_SIDEBAR_SECTIONS, parseSidebarSections } from "../../lib/sidebar-sections-storage";
import { Sidebar, type ProjectSessionGroup, type SidebarProps } from "./sidebar";
import { sidebarSessionMark } from "./sidebar-session-row";
import { reloadSidebarSections } from "./sidebar-sections";
import { chatsWithBackgroundWork } from "../../app/use-chats-with-background-work";

// The folds outlive a sidebar and are saved, so each case starts as a first launch;
// the marks at Settings read machines and a server that never answer, so they stay away.
beforeEach(() => {
  window.localStorage.removeItem(SIDEBAR_SECTIONS_STORAGE_KEY);
  reloadSidebarSections();
  const calls = ["getMachineStarts", "onMachineStartsChanged", "listMachines", "onMachinesUpdated", "getAwsWorkerStatus", "getHostedMachines", "onHostedMachinesUpdated", "onRemoteVmSetupProgress", "onMachineAccountSignInProgress", "getHubSetupState", "onHubSetupProgress"];
  Object.assign(window, { consensus: Object.fromEntries(calls.map((name) => [name, name.startsWith("on") ? () => () => undefined : () => new Promise(() => undefined)])) });
});

function key(overrides: Partial<ShortcutKeyEvent>): ShortcutKeyEvent {
  return { key: "k", code: "KeyK", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...overrides };
}

test("search opens with Command-K on macOS and Ctrl-K elsewhere, on any keyboard layout", () => {
  assert.equal(isChatSearchShortcut(key({ metaKey: true }), true), true);
  assert.equal(isChatSearchShortcut(key({ ctrlKey: true }), true), false);
  assert.equal(isChatSearchShortcut(key({ ctrlKey: true }), false), true);
  assert.equal(isChatSearchShortcut(key({ metaKey: true }), false), false);
  assert.equal(isChatSearchShortcut(key({ key: "K", metaKey: true }), true), true);
  // A Russian layout reports its own letter for the physical K key.
  assert.equal(isChatSearchShortcut(key({ key: "л", metaKey: true }), true), true);
  assert.equal(isChatSearchShortcut(key({ metaKey: true, shiftKey: true }), true), false);
  assert.equal(isChatSearchShortcut(key({ metaKey: true, altKey: true }), true), false);
  assert.equal(isChatSearchShortcut(key({ key: "j", code: "KeyJ", metaKey: true }), true), false);
  assert.equal(isChatSearchShortcut(key({}), true), false);
  // On Dvorak the physical K key types "t": Command-T must not open search.
  assert.equal(isChatSearchShortcut(key({ key: "t", code: "KeyK", metaKey: true }), true), false);
  assert.equal(isChatSearchShortcut(key({ metaKey: true, ctrlKey: true }), true), false);
  assert.equal(isChatSearchShortcut(key({ metaKey: true, ctrlKey: true }), false), false);
  // A synthetic keydown can arrive without a key at all.
  assert.equal(isChatSearchShortcut(key({ key: undefined as unknown as string, code: "", metaKey: true }), true), false);
  assert.equal(chatSearchShortcutLabel(true), "⌘K");
  assert.equal(chatSearchShortcutLabel(false), "Ctrl K");
  assert.equal(chatSearchShortcutAria(true), "Meta+K");
  assert.equal(chatSearchShortcutAria(false), "Control+K");
});

test("the sidebar leads with search and New chat, has no Activity, and keeps Settings at the bottom", () => {
  const calls: string[] = [];
  const renderer = renderSidebar({
    onOpenSearch: () => calls.push("search"),
    onNewSession: () => calls.push("new"),
    onOpenSettings: () => calls.push("settings")
  });

  const order = renderer.root
    .findAll((node) => typeof node.type === "string" && typeof node.props["data-testid"] === "string")
    .map((node) => node.props["data-testid"] as string)
    .filter((id) => ["chat-search-trigger", "new-chat", "sidebar-activity", "project-group", "sidebar-settings"].includes(id));
  // The desktop has no Activity view (the User, 2026-11-26): nothing between
  // New chat and the chat lists.
  assert.deepEqual(order, ["chat-search-trigger", "new-chat", "project-group", "sidebar-settings"]);

  const search = byTestId(renderer, "chat-search-trigger");
  assert.equal(search.props["aria-label"], "Search chats");
  assert.equal(search.props["aria-keyshortcuts"], "Meta+K");
  assert.equal(textOf(byTestId(renderer, "chat-search-shortcut")), "⌘K");

  search.props.onClick();
  byTestId(renderer, "new-chat").props.onClick();
  byTestId(renderer, "sidebar-settings").props.onClick();
  assert.deepEqual(calls, ["search", "new", "settings"]);
});

test("Windows shows Ctrl K, and New chat is disabled while busy", () => {
  const renderer = renderSidebar({ macShortcuts: false, busy: true });
  assert.equal(textOf(byTestId(renderer, "chat-search-shortcut")), "Ctrl K");
  assert.equal(byTestId(renderer, "new-chat").props.disabled, true);
});

test("the global shortcut opens search once, and not over another dialog or after unmount", async () => {
  // jsdom reports a non-Mac platform, so the shortcut is Ctrl+K here.
  let opened = 0;
  function Harness(): null {
    useChatSearchShortcut(() => { opened += 1; });
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const press = (init: KeyboardEventInit): KeyboardEvent => {
    const event = new window.KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  };
  try {
    await domAct(async () => { root.render(<Harness />); });
    const first = press({});
    assert.equal(opened, 1);
    assert.equal(first.defaultPrevented, true);
    press({ repeat: true });
    assert.equal(opened, 1);
    const handled = new window.KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    assert.equal(opened, 1);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-state", "open");
    document.body.append(dialog);
    const overDialog = press({});
    assert.equal(opened, 1);
    assert.equal(overDialog.defaultPrevented, false);
    dialog.remove();
    await domAct(async () => { root.unmount(); });
    press({});
    assert.equal(opened, 1);
  } finally {
    container.remove();
  }
});

test("Pinned and Recents come before the projects, and Pinned only when a chat is pinned", () => {
  const pinned = { ...summary("chat-p", "Pinned plan"), pinned: true, pinnedAt: "2026-11-15T00:00:00.000Z" };
  const renderer = renderSidebar({ pinnedSessions: [pinned], recentSessions: [summary("chat-1", "Checkout retry flow"), pinned] });
  const order = renderer.root
    .findAll((node) => typeof node.type === "string" && typeof node.props["data-testid"] === "string")
    .map((node) => node.props["data-testid"] as string)
    .filter((id) => ["new-chat", "pinned-group", "recents-group", "projects-heading", "project-group", "sidebar-settings"].includes(id));
  assert.deepEqual(order, ["new-chat", "pinned-group", "recents-group", "projects-heading", "project-group", "sidebar-settings"]);
  const rowsIn = (section: string) => renderer.root
    .findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "project-session" && node.props["data-section"] === section)
    .map((node) => node.props["data-conversation-id"] as string);
  assert.deepEqual(rowsIn("pinned"), ["chat-p"]);
  assert.deepEqual(rowsIn("recent"), ["chat-1", "chat-p"], "a pinned chat is among the recent ones too");
  assert.deepEqual(rowsIn("project"), ["chat-1"]);

  // Folding Recents hides its rows, not the projects'.
  act(() => byTestId(renderer, "recents-group-toggle").props.onClick());
  assert.deepEqual(rowsIn("recent"), []);
  assert.deepEqual(rowsIn("project"), ["chat-1"]);

  const none = renderSidebar({ recentSessions: [summary("chat-1", "Checkout retry flow")] });
  assert.equal(none.root.findAllByProps({ "data-testid": "pinned-group" }).length, 0);
});

test("what the User folded stays folded through Settings and the next launch", () => {
  const webChats = Array.from({ length: 7 }, (_, index) => summary(`web-${index}`, `Web ${index}`));
  const props: Partial<SidebarProps> = {
    recentSessions: [summary("web-0", "Web 0")],
    archivedSessions: [summary("old", "Old")],
    projectGroups: [
      { key: "web", label: "shop-web", repoPath: "/tmp/shop-web", sessions: webChats },
      { key: "api", label: "shop-api", repoPath: "/tmp/shop-api", sessions: [summary("api-0", "Api 0")] }
    ]
  };
  const expectFolds = (renderer: ReactTestRenderer): void => {
    assert.equal(inProject(renderer, "api", "project-toggle").props["aria-expanded"], false);
    assert.deepEqual(rowsIn(renderer, "project"), webChats.map((chat) => chat.id), "shop-web keeps all its chats shown, shop-api stays folded");
    assert.deepEqual(rowsIn(renderer, "recent"), []);
    assert.deepEqual(rowsIn(renderer, "archived"), ["old"]);
  };

  const before = renderSidebar(props);
  act(() => inProject(before, "api", "project-toggle").props.onClick());
  act(() => inProject(before, "web", "project-show-more").props.onClick());
  act(() => byTestId(before, "recents-group-toggle").props.onClick());
  act(() => byTestId(before, "archived-toggle").props.onClick());
  // Opening Settings unmounts the chats sidebar; coming back mounts a new one.
  act(() => before.unmount());
  const afterSettings = renderSidebar(props);
  expectFolds(afterSettings);

  act(() => afterSettings.unmount());
  // A new launch knows only what was saved.
  reloadSidebarSections();
  const reopened = renderSidebar(props);
  expectFolds(reopened);
  act(() => inProject(reopened, "web", "project-show-less").props.onClick());
  act(() => reopened.unmount());
  reloadSidebarSections();
  assert.deepEqual(rowsIn(renderSidebar(props), "project"), webChats.slice(0, 5).map((chat) => chat.id));
});

test("a project that goes away leaves the other projects' folds alone", () => {
  const webChats = Array.from({ length: 7 }, (_, index) => summary(`web-${index}`, `Web ${index}`));
  const groups: ProjectSessionGroup[] = [
    { key: "web", label: "shop-web", repoPath: "/tmp/shop-web", sessions: webChats },
    { key: "api", label: "shop-api", repoPath: "/tmp/shop-api", sessions: [summary("api-0", "Api 0")] },
    { key: "docs", label: "shop-docs", repoPath: "/tmp/shop-docs", sessions: [summary("docs-0", "Docs 0")] }
  ];
  const withoutApi = groups.filter((group) => group.key !== "api");
  const expectFolds = (renderer: ReactTestRenderer): void => {
    assert.equal(inProject(renderer, "docs", "project-toggle").props["aria-expanded"], false);
    assert.deepEqual(rowsIn(renderer, "project"), webChats.map((chat) => chat.id));
  };

  const renderer = renderSidebar({ projectGroups: groups });
  act(() => inProject(renderer, "api", "project-toggle").props.onClick());
  act(() => inProject(renderer, "docs", "project-toggle").props.onClick());
  act(() => inProject(renderer, "web", "project-show-more").props.onClick());
  act(() => renderer.update(sidebarElement({ projectGroups: withoutApi })));
  expectFolds(renderer);

  act(() => renderer.unmount());
  reloadSidebarSections();
  expectFolds(renderSidebar({ projectGroups: withoutApi }));
});

test("a damaged saved sidebar falls back, part by part, to how a new window shows it", () => {
  assert.deepEqual(parseSidebarSections(null), DEFAULT_SIDEBAR_SECTIONS);
  assert.deepEqual(parseSidebarSections("{"), DEFAULT_SIDEBAR_SECTIONS);
  assert.deepEqual(parseSidebarSections("[\"/tmp/shop-web\"]"), DEFAULT_SIDEBAR_SECTIONS);
  assert.deepEqual(
    parseSidebarSections(JSON.stringify({ collapsedProjectKeys: ["/tmp/shop-web", 3], recentsCollapsed: true, archivedCollapsed: "no" })),
    { ...DEFAULT_SIDEBAR_SECTIONS, collapsedProjectKeys: new Set(["/tmp/shop-web"]), recentsCollapsed: true }
  );
});

test("a chat row shows one mark: work, else a waiting question, else something new, else none", () => {
  assert.equal(sidebarSessionMark({ working: true, waitingChoice: true, unread: true }), "working");
  assert.equal(sidebarSessionMark({ working: false, waitingChoice: true, unread: true }), "waiting");
  assert.equal(sidebarSessionMark({ working: false, waitingChoice: false, unread: true }), "unread");
  assert.equal(sidebarSessionMark({ working: false, waitingChoice: false, unread: false }), "none");
  // Background tasks are work, after a question and something new.
  assert.equal(sidebarSessionMark({ working: false, waitingChoice: false, unread: false, backgroundWork: true }), "working");
  assert.equal(sidebarSessionMark({ working: false, waitingChoice: true, unread: false, backgroundWork: true }), "waiting");
  assert.equal(sidebarSessionMark({ working: false, waitingChoice: false, unread: true, backgroundWork: true }), "unread");
  // An open urgent alert stands in place of any other mark (the User, 2026-12-09).
  assert.equal(sidebarSessionMark({ urgentAlert: true, working: true, waitingChoice: true, unread: true, backgroundWork: true }), "alert");

  const rows = [
    { ...summary("busy", "Busy"), running: true, waitingChoice: true },
    { ...summary("asks", "Asks"), waitingChoice: true },
    { ...summary("news", "News") },
    { ...summary("tasks", "Tasks") },
    { ...summary("tasks-news", "Tasks and news") }
  ];
  const renderer = renderSidebar({ recentSessions: rows, unreadIds: new Set(["asks", "news", "busy", "tasks-news"]), backgroundWorkIds: new Set(["tasks", "tasks-news"]) });
  const row = (id: string) => renderer.root.find((node) => typeof node.type === "string" && node.props["data-section"] === "recent" && node.props["data-conversation-id"] === id);
  const marks = (id: string) => [row(id).props["data-running"], row(id).props["data-waiting"], row(id).props["data-unread"]];
  assert.deepEqual(marks("busy"), ["true", undefined, undefined]);
  assert.deepEqual(marks("asks"), [undefined, "true", undefined]);
  assert.deepEqual(marks("news"), [undefined, undefined, "true"]);
  assert.deepEqual(marks("tasks"), ["true", undefined, undefined], "a member's background tasks are work too, with no turn running");
  assert.deepEqual(marks("tasks-news"), [undefined, undefined, "true"], "a new reply is not hidden behind hours of background work");
  assert.equal(row("asks").findAll((node) => node.props["data-testid"] === "session-waiting-mark").length, 1);
});

test("a chat whose work is all held up by her cards waits for her, not works, and works again once she answers", () => {
  const rows = [
    // A member's question, permission or plan approval stops its turn: the run is live.
    { ...summary("held", "Held"), running: true, replyPending: true, waitsForUser: true },
    // A machine member's turn, no run here: its card holds it all the same.
    { ...summary("held-remote", "Held remote"), replyPending: true, waitsForUser: true },
    // She answered: the turn goes on.
    { ...summary("answered", "Answered"), running: true, replyPending: true }
  ];
  const renderer = renderSidebar({ recentSessions: rows, unreadIds: new Set(["held"]) });
  const row = (id: string) => renderer.root.find((node) => typeof node.type === "string" && node.props["data-section"] === "recent" && node.props["data-conversation-id"] === id);
  const marks = (id: string) => [row(id).props["data-running"], row(id).props["data-waiting"], row(id).props["data-unread"], row(id).props["aria-busy"]];
  assert.deepEqual(marks("held"), [undefined, "true", undefined, undefined]);
  assert.deepEqual(marks("held-remote"), [undefined, "true", undefined, undefined]);
  assert.deepEqual(marks("answered"), ["true", undefined, undefined, "true"]);
  assert.equal(row("held").findAll((node) => node.props["data-testid"] === "session-waiting-mark").length, 1);
});

test("a chat stays working while any member's background tasks run, by the first read and every change after it", () => {
  const changes = (...items: Array<[string, string, boolean]>) => {
    const byChat = new Map<string, Map<string, boolean>>();
    for (const [chat, member, working] of items) byChat.set(chat, new Map(byChat.get(chat)).set(member, working));
    return byChat;
  };
  const read = { a: ["main", "codex"], b: ["main"] };
  assert.deepEqual([...chatsWithBackgroundWork(read, changes())], ["a", "b"]);
  assert.deepEqual([...chatsWithBackgroundWork(read, changes(["a", "main", false]))], ["a", "b"], "one member ended, another still runs");
  assert.deepEqual([...chatsWithBackgroundWork(read, changes(["a", "main", false], ["a", "codex", false]))], ["b"]);
  // A change pushed before the read came back is not undone by it.
  assert.deepEqual([...chatsWithBackgroundWork(read, changes(["b", "main", false], ["c", "main", true]))], ["a", "c"]);
});

test("a chat row shows the time of its last message wherever no mark takes the place, never on a save's time (the User, 2026-12-13)", () => {
  const realNow = Date.now;
  Date.now = () => Date.parse("2026-12-13T12:00:00.000Z");
  try {
    const [saved, last] = ["2026-12-13T11:59:00.000Z", "2026-12-13T10:00:00.000Z"];
    const rows = [
      { ...summary("idle", "Idle"), updatedAt: saved, lastMessageAt: last },
      { ...summary("empty", "Empty"), createdAt: "2026-12-13T09:00:00.000Z", updatedAt: saved },
      { ...summary("news", "News"), updatedAt: saved, lastMessageAt: last }
    ];
    const renderer = renderSidebar({ recentSessions: rows, unreadIds: new Set(["news"]) });
    const time = (id: string) => renderer.root.find((n) => typeof n.type === "string" && n.props["data-section"] === "recent" && n.props["data-conversation-id"] === id).findAll((n) => n.props["data-testid"] === "session-time")[0]!;
    assert.deepEqual([textOf(time("idle")), textOf(time("empty"))], ["2h", "3h"]);
    assert.doesNotMatch(String(time("idle").props.className), /\bhidden\b/);
    assert.match(String(time("news").props.className), /\bhidden\b/);
  } finally {
    Date.now = realNow;
  }
});

test("Sidebar refreshes row relative time on its 60s clock without new props", () => {
  const realNow = Date.now;
  const realSetInterval = window.setInterval;
  const realClearInterval = window.clearInterval;
  let now = Date.parse("2026-12-07T12:00:00.000Z");
  let tick: (() => void) | undefined;
  let cleared = 0;
  Date.now = () => now;
  window.setInterval = ((cb: TimerHandler, ms?: number) => {
    if (ms === 60_000 && typeof cb === "function") tick = cb as () => void;
    return 42;
  }) as unknown as typeof window.setInterval;
  window.clearInterval = ((id?: number) => { if (id === 42) cleared += 1; }) as typeof window.clearInterval;
  try {
    const recent = { ...summary("c-fresh", "Fresh"), updatedAt: "2026-12-07T12:00:00.000Z", lastMessageAt: "2026-12-07T12:00:00.000Z" };
    const renderer = renderSidebar({ recentSessions: [recent] });
    const rowText = () => textOf(
      renderer.root.find((node) => typeof node.type === "string" && node.props["data-section"] === "recent" && node.props["data-conversation-id"] === "c-fresh")
    );
    assert.equal(rowText(), "Freshnow");
    assert.ok(tick, "registers a 60s interval");
    now += 20 * 60_000;
    act(() => { tick!(); });
    assert.equal(rowText(), "Fresh20m");
    act(() => { renderer.unmount(); });
    assert.equal(cleared, 1);
  } finally {
    Date.now = realNow;
    window.setInterval = realSetInterval;
    window.clearInterval = realClearInterval;
  }
});

function sidebarElement(overrides: Partial<SidebarProps>): JSX.Element {
  return (
    <Sidebar
      projectGroups={[{
        key: "repo",
        label: "shop-web",
        repoPath: "/tmp/shop-web",
        sessions: [summary("chat-1", "Checkout retry flow")]
      }]}
      macShortcuts
      onOpenSearch={() => undefined}
      onOpenSettings={() => undefined}
      onSelect={() => undefined}
      onNewSession={() => undefined}
      onNewProjectSession={() => undefined}
      {...overrides}
    />
  );
}

function renderSidebar(overrides: Partial<SidebarProps>): ReactTestRenderer {
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(sidebarElement(overrides)); });
  assert.ok(renderer);
  return renderer;
}

function inProject(renderer: ReactTestRenderer, key: string, testId: string): ReactTestInstance {
  return renderer.root
    .find((node) => node.props["data-testid"] === "project-group" && node.props["data-project-key"] === key)
    .find((node) => typeof node.type === "string" && node.props["data-testid"] === testId);
}

function rowsIn(renderer: ReactTestRenderer, section: string): string[] {
  return renderer.root
    .findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "project-session" && node.props["data-section"] === section)
    .map((node) => node.props["data-conversation-id"] as string);
}

function byTestId(renderer: ReactTestRenderer, testId: string): ReactTestInstance {
  return renderer.root.find((node) => typeof node.type === "string" && node.props["data-testid"] === testId);
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === "string" ? child : textOf(child)).join("");
}

function summary(id: string, title: string): ConversationSummary {
  return { id, title, kind: "chat", createdAt: "2026-09-24T00:00:00.000Z", updatedAt: "2026-09-24T00:00:00.000Z" } as ConversationSummary;
}
