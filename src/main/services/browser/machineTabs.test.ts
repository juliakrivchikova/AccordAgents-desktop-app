import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserEvent } from "../../../shared/browser";
import type { MachineBrowserAsk } from "../../../shared/machineBrowser";
import { ChatTabs, type ListedTab } from "./chatBrowser";
import { MachineTabs, type BrowserMachine } from "./machineTabs";

const CHAT = "chat";
const page = (id: string, url = `https://${id}.example/`) => ({ id, url, title: id, loading: false, canGoBack: false, canGoForward: false });

function computer() {
  const vm: BrowserMachine = { id: "vm", name: "team-vm", connected: true, hasBrowser: true };
  let machines = [vm];
  const asked: MachineBrowserAsk[] = [];
  const events: BrowserEvent[] = [];
  const closed = new Set<string>();
  const list = new ChatTabs<ListedTab>(() => ({ tabs: [] }));
  const tabs: MachineTabs = new MachineTabs({
    machines: () => machines, tabs: list, changed: () => undefined, emit: (event) => events.push(event), savePicture: async () => undefined, log: () => undefined,
    send: async (_machineId, requestId, ask) => {
      asked.push(ask);
      tabs.take("vm", { type: "answer", requestId });
    },
    closings: {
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
  return { tabs, list, asked, events, link, greet, shown, remove: () => { machines = []; tabs.machinesChanged(); } };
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
