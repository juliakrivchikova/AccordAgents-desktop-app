import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserEvent } from "../../../shared/browser";
import type { MachineBrowserAsk } from "../../../shared/machineBrowser";
import type { StoredMachineTab } from "./browserStore";
import { ChatTabs, type ListedTab } from "./chatBrowser";
import { MachineTabs, type BrowserMachine, type MachineTab } from "./machineTabs";

const CHAT = "chat";
const page = (id: string, url = `https://${id}.example/`) => ({ id, url, title: id, loading: false, canGoBack: false, canGoForward: false });

/** `stored`: the tabs from before the app started. */
function computer(...stored: StoredMachineTab[]) {
  const vm: BrowserMachine = { id: "vm", name: "team-vm", connected: true, hasBrowser: true };
  let machines = [vm];
  const asked: MachineBrowserAsk[] = [];
  const events: BrowserEvent[] = [];
  const shows: Array<string | undefined> = [];
  const closed = new Set<string>();
  const list = new ChatTabs<ListedTab>(() => ({ tabs: stored.map((tab) => tabs.restore(tab)) }));
  const tabs: MachineTabs = new MachineTabs({
    machines: () => machines, tabs: list, changed: () => undefined, emit: (event) => events.push(event), show: (_id, tabId) => shows.push(tabId), savePicture: async () => undefined, log: () => undefined,
    send: async (_machineId, requestId, ask) => {
      asked.push(ask);
      tabs.take("vm", { type: "answer", requestId });
    },
    store: {
      chatsWith: () => list.has(CHAT) || stored.length ? [CHAT] : [],
      add: (_machineId, id) => closed.add(id), has: (_machineId, id) => closed.has(id),
      keepOnly: (_machineId, ids) => { for (const id of closed) if (!ids.includes(id)) closed.delete(id); }
    }
  });
  const link = (connected: boolean): void => {
    vm.connected = connected;
    tabs.machinesChanged();
  };
  const greet = (...ids: string[]): void => tabs.take("vm", { type: "chats", chats: ids.length ? [{ conversationId: CHAT, tabs: ids.map((id) => page(id)) }] : [] });
  const shown = () => list.of(CHAT).tabs.map((tab) => { const { id, url, loading, machine } = tab.state(); return { id, url, loading, link: machine?.link }; });
  return { tabs, list, asked, events, shows, link, greet, shown, remove: () => { machines = []; tabs.machinesChanged(); } };
}

test("a machine that goes away is waited for, then its pages say so, and they come back with it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { link, greet, shown } = computer();
  greet("a");
  assert.deepEqual(shown(), [{ id: "a", url: "https://a.example/", loading: false, link: "connected" }]);
  link(false);
  assert.deepEqual(shown().map(({ loading, link }) => [loading, link]), [[true, "connecting"]]);
  t.mock.timers.tick(20_100);
  assert.deepEqual(shown().map(({ loading, link }) => [loading, link]), [[false, "away"]]);
  link(true);
  // It is there once it said what it has.
  assert.equal(shown()[0]!.link, "away");
  greet("a");
  assert.equal(shown()[0]!.link, "connected");
});

test("what the User did to its tabs meanwhile, the machine is asked for once it is back", async () => {
  const { tabs, list, asked, link, greet, shown } = computer();
  greet("a", "b");
  link(false);
  const [first, second] = list.of(CHAT).tabs as Parameters<MachineTabs["command"]>[1][];
  await tabs.command(CHAT, first!, { type: "close" });
  await tabs.command(CHAT, second!, { type: "open", address: "https://new.example/" });
  const opened = tabs.open(CHAT, "vm", "https://c.example/");
  assert.deepEqual(asked, []);
  link(true);
  greet("a", "b");
  assert.deepEqual(asked, [
    { type: "tab", conversationId: CHAT, tabId: first!.id, command: { type: "close" } },
    { type: "tab", conversationId: CHAT, tabId: second!.id, command: { type: "open", address: "https://new.example/" } },
    { type: "new-tab", conversationId: CHAT, tabId: opened.id, url: "https://c.example/" }
  ].sort((one, other) => ["a", "b", opened.id].indexOf(one.tabId) - ["a", "b", opened.id].indexOf(other.tabId)));
  assert.deepEqual(shown().map(({ id }) => id), [second!.id, opened.id]);
});

test("a page the User reads stays in front of what a member opens on a machine, and a sign-in window leads back to its page", () => {
  const { tabs, list, greet, remove, shown } = computer();
  greet("a");
  list.select(CHAT, "a");
  tabs.take("vm", { type: "chat", chat: { conversationId: CHAT, tabs: [page("a"), page("b"), { ...page("window"), windowOf: "a" }] } });
  tabs.take("vm", { type: "front", conversationId: CHAT, tabId: "window" });
  assert.equal(list.active(CHAT)?.id, "window");
  tabs.take("vm", { type: "chat", chat: { conversationId: CHAT, tabs: [page("a"), page("b")] } });
  assert.equal(list.active(CHAT)?.id, "a");
  remove();
  assert.deepEqual(shown(), []);
});

test("tabs from before the app started are what the machine has now, and it is told what it missed", () => {
  const before = { machineId: "vm", title: "" };
  const { asked, greet, shown } = computer(
    { ...before, id: "gone", url: "https://gone.example/" }, { ...before, id: "new", url: "https://new.example/", untold: "tab" }, { ...before, id: "a", url: "https://typed.example/", untold: "address" }
  );
  greet();
  assert.deepEqual(shown().map(({ id }) => id), ["new"]);
  assert.deepEqual(asked, [{ type: "new-tab", conversationId: CHAT, tabId: "new", url: "https://new.example/" }]);

  const other = computer({ ...before, id: "a", url: "https://typed.example/", untold: "address" });
  other.greet("a");
  assert.equal(other.shown()[0]!.url, "https://typed.example/");
  assert.deepEqual(other.asked, [{ type: "tab", conversationId: CHAT, tabId: "a", command: { type: "open", address: "https://typed.example/" } }]);
});

test("a window that turns out to be a member's is not taken for the User's page", () => {
  const { tabs, list } = computer();
  const chat = (byMember?: true): void => tabs.take("vm", { type: "chat", chat: { conversationId: CHAT, tabs: [{ ...page("a"), byMember }] } });
  chat();
  assert.ok(list.showsUsersPage(CHAT));
  chat(true);
  assert.ok(!list.showsUsersPage(CHAT));
});

test("a page a member opened while the two were apart brings the panel up as they meet, once", () => {
  const { tabs, list, shows, link, greet } = computer();
  const meet = (...of: Array<ReturnType<typeof page> & { openedAt?: number; byMember?: true }>): void =>
    tabs.take("vm", { type: "chats", chats: [{ conversationId: CHAT, tabs: of }] });
  greet();
  link(false);
  link(true);
  meet({ ...page("a"), openedAt: 1 }, { ...page("b"), openedAt: 2 });
  assert.deepEqual([shows, list.active(CHAT)?.id], [["b"], "b"]);
  // She closed the panel: neither meeting again nor a page from before is a reason.
  meet({ ...page("a"), openedAt: 1 }, { ...page("b"), openedAt: 2, byMember: true }, page("c"));
  assert.deepEqual(shows, ["b"]);
  // Another page in the same tab is.
  meet({ ...page("a", "https://next.example/"), openedAt: 3 }, { ...page("b"), openedAt: 2 });
  assert.deepEqual([shows, list.active(CHAT)?.id], [["b", "a"], "a"]);
});

test("after a restart the panel comes up for a member's new page only, in front of its older one", () => {
  const meet = (tabs: MachineTabs, ...of: Array<ReturnType<typeof page> & { openedAt: number }>): void =>
    tabs.take("vm", { type: "chats", chats: [{ conversationId: CHAT, tabs: of.map((tab) => ({ ...tab, byMember: true })) }] });
  // The second address is not opened again: its tab is known all the same.
  for (const url of ["https://a.example/", "blob:https://a.example/1"]) {
    const old = { ...page("a", url), openedAt: 3 };
    const before = computer();
    meet(before.tabs, old);
    const restarted = (): ReturnType<typeof computer> => {
      const app = computer(...(before.list.of(CHAT).tabs as MachineTab[]).map((tab) => tab.stored()));
      app.list.select(CHAT, "a");
      return app;
    };
    const same = restarted();
    meet(same.tabs, old);
    assert.deepEqual(same.shows, []);
    const { tabs, list, shows } = restarted();
    meet(tabs, old, { ...page("b"), openedAt: 4 });
    assert.deepEqual([shows, list.active(CHAT)?.id], [["b"], "b"]);
  }
});

test("members here are told of the pages members opened there, never of the User's own", async () => {
  const { tabs, list, link } = computer();
  const meet = (to: MachineTabs, openedAt = 1): void => to.take("vm", { type: "chats", chats: [{ conversationId: CHAT, tabs: [
    { ...page("a"), byMember: true, openedAt }, { ...page("clicked"), byMember: true }, { ...page("empty", ""), byMember: true }, page("hers")
  ] }] });
  const told = (of = tabs): unknown[] => of.membersPages(CHAT).map(({ id, url, device, connected, front }) => [id, url, device, connected, front]);
  meet(tabs);
  const clicked = ["clicked", "https://clicked.example/", "team-vm", true, false];
  assert.deepEqual(told(), [["a", "https://a.example/", "team-vm", true, true], clicked]);
  const tab = list.of(CHAT).tabs.find(({ id }) => id === "a") as MachineTab;
  // The same address again is the member's page still, another one is hers.
  await tabs.command(CHAT, tab, { type: "open", address: "https://a.example/" });
  assert.equal(told().length, 2);
  await tabs.command(CHAT, tab, { type: "open", address: "https://bank.example/" });
  meet(tabs);
  assert.deepEqual(told(), [clicked]);

  // Whose they are holds after a restart, before the machine is back and also if its program forgot it.
  const restarted = computer(...(list.of(CHAT).tabs as MachineTab[]).map((item) => item.stored()));
  assert.deepEqual(told(restarted.tabs), []);
  meet(tabs, 2);
  const again = computer(...(list.of(CHAT).tabs as MachineTab[]).map((item) => item.stored()));
  assert.deepEqual(told(again.tabs), [["a", "https://a.example/", "team-vm", false, false]]);
  link(false);
  assert.deepEqual(told().map((of) => (of as unknown[])[3]), [false, false]);
  tabs.take("vm", { type: "chat", chat: { conversationId: CHAT, tabs: [page("hers")] } });
  assert.deepEqual(told(), []);
});

test("a machine's program that keeps no openedAt still brings the panel up, a newer one does so once", () => {
  const { tabs, shows, greet } = computer();
  greet("a");
  tabs.take("vm", { type: "show", conversationId: CHAT });
  assert.deepEqual(shows, [undefined]);
  tabs.take("vm", { type: "chat", chat: { conversationId: CHAT, tabs: [{ ...page("a"), openedAt: 1 }] } });
  tabs.take("vm", { type: "show", conversationId: CHAT, tabId: "a" });
  assert.deepEqual(shows, [undefined, "a"]);
});

test("a tab she closed while its machine was away brings no panel up", async () => {
  const { tabs, list, shows, link, greet } = computer();
  greet("a");
  link(false);
  await tabs.command(CHAT, list.of(CHAT).tabs[0] as MachineTab, { type: "close" });
  link(true);
  tabs.take("vm", { type: "chats", chats: [{ conversationId: CHAT, tabs: [{ ...page("a"), openedAt: 1 }] }] });
  assert.deepEqual([shows, list.of(CHAT).tabs], [[], []]);
});
