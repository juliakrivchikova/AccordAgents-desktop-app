import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { BrowserCommand, BrowserEvent, BrowserShow, BrowserTabState } from "../../shared/browser";
import type { Conversation } from "../../shared/types";
import type { ArtifactsState } from "../components/artifacts/use-artifacts";
import {
  backChatSlotPanel, chatSlotHasBack, getChatSlotPanel, resetChatSlotPanelStoreForTests, setChatSlotPanel, subscribeChatSlotPanels, type ChatSlotPanel
} from "../components/chat/chat-right-panel-store";
import { markTyped, sidePanelInUse } from "../lib/unsaved-text";
import { useBrowserPanel } from "./use-browser-panel";

const CHAT = "chat-1";
const SESSION: ChatSlotPanel = { kind: "member", participantId: "texts" };
const any = (): boolean => true;
const back = (): void => act(() => backChatSlotPanel(CHAT, any, undefined));

let root: Root;
let host: HTMLElement;
let tell: (event: BrowserEvent) => void;
/** What the main process still keeps. */
let kept: BrowserShow[];
/** The tabs brought to the front. */
let fronted: string[];

/** The top bar's button, and a side panel with one field while it shows no browser. */
const Chat = ({ draftKept }: { draftKept?: boolean }): JSX.Element => {
  const slot = useSyncExternalStore(subscribeChatSlotPanels, () => getChatSlotPanel(CHAT));
  const artifacts = {
    fileTarget: slot?.kind === "browser" ? slot : undefined,
    openBrowser: () => setChatSlotPanel(CHAT, { kind: "browser" }),
    closePanel: () => setChatSlotPanel(CHAT, undefined)
  } as unknown as ArtifactsState;
  const { toggle } = useBrowserPanel({ activeChat: { id: CHAT } as Conversation, artifacts, enabled: true });
  return (
    <TooltipProvider>
      {toggle}
      <div onInput={markTyped}>{slot && slot.kind !== "browser" && <textarea data-kept={draftKept ? "" : undefined} />}</div>
    </TooltipProvider>
  );
};

const mount = async (element: JSX.Element): Promise<void> => act(async () => root.render(element));
const field = (): HTMLTextAreaElement => host.querySelector("textarea")!;
const dot = (): Element | null => host.querySelector("[data-testid=browser-dot]");
const memberOpensPage = (tabId: string): void => act(() => {
  const show = { conversationId: CHAT, tabId };
  kept = [show];
  tell({ type: "show", ...show });
});
const type = (text: string): void => act(() => {
  field().focus();
  field().value = text;
  field().dispatchEvent(new window.Event("input", { bubbles: true }));
});

beforeEach(() => {
  kept = [];
  fronted = [];
  localStorage.clear();
  resetChatSlotPanelStoreForTests();
  const listeners = new Set<(event: BrowserEvent) => void>();
  tell = (event) => listeners.forEach((listener) => listener(event));
  Object.assign(window, {
    consensus: {
      onBrowserEvent: (listener: (event: BrowserEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
      browserShows: async () => [...kept],
      browserShown: async (conversationId: string) => { kept = kept.filter((show) => show.conversationId !== conversationId); },
      browserCommand: async (_conversationId: string, command: BrowserCommand) => { if (command.type === "select-tab") fronted.push(command.tabId); }
    }
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("a member's pages take the panel's place once, and Back returns it for good", async () => {
  setChatSlotPanel(CHAT, SESSION);
  await mount(<Chat />);
  memberOpensPage("1");
  // The browser is there: which page is in front stays as it is.
  memberOpensPage("2");
  assert.deepEqual(getChatSlotPanel(CHAT), { kind: "browser" });
  assert.deepEqual([kept, fronted], [[], ["1"]]);
  back();
  assert.deepEqual(getChatSlotPanel(CHAT), SESSION);
  assert.equal(chatSlotHasBack(CHAT, any), false);
  assert.equal(dot(), null);
  memberOpensPage("3");
  assert.deepEqual(getChatSlotPanel(CHAT), { kind: "browser" });
  assert.deepEqual(fronted, ["1", "3"]);
});

test("pages opened while there was no window come up in their chats, on screen or not", async () => {
  kept = [{ conversationId: CHAT }, { conversationId: "chat-2", tabId: "2" }];
  setChatSlotPanel("chat-2", SESSION);
  await mount(<Chat />);
  assert.deepEqual([getChatSlotPanel(CHAT), getChatSlotPanel("chat-2")], [{ kind: "browser" }, { kind: "browser" }]);
  assert.equal(chatSlotHasBack("chat-2", any), true);
  assert.deepEqual([kept, fronted], [[], ["2"]]);
});

test("text not saved keeps its panel, and the button has a dot until the browser is opened", async () => {
  setChatSlotPanel(CHAT, { kind: "task", taskId: "t1" });
  await mount(<Chat />);
  type("half a comment");
  act(() => field().blur());
  memberOpensPage("1");
  assert.equal(getChatSlotPanel(CHAT)?.kind, "task");
  assert.equal(field().value, "half a comment");
  assert.ok(dot());
  // A window opened anew still knows of it.
  assert.deepEqual([kept.length, fronted], [1, []]);
  act(() => host.querySelector<HTMLElement>("[data-testid=browser-toggle]")!.click());
  assert.equal(getChatSlotPanel(CHAT)?.kind, "browser");
  assert.equal(dot(), null);
  assert.deepEqual([kept, fronted], [[], ["1"]]);
  act(() => setChatSlotPanel(CHAT, undefined));
  assert.equal(dot(), null);
});

test("a kept draft holds its panel only while it is being typed", async () => {
  setChatSlotPanel(CHAT, SESSION);
  await mount(<Chat draftKept />);
  type("a message to the me");
  memberOpensPage("1");
  assert.deepEqual(getChatSlotPanel(CHAT), SESSION);
  assert.ok(dot());
  // Its page closed, there is nothing to show, whatever else is open.
  const open = (...ids: string[]): void => act(() => tell({ type: "tabs", state: { conversationId: CHAT, tabs: ids.map((id) => ({ id }) as BrowserTabState) } }));
  open("1", "hers");
  assert.ok(dot());
  open("hers");
  assert.deepEqual([dot(), kept], [null, []]);
  act(() => field().blur());
  memberOpensPage("2");
  assert.equal(getChatSlotPanel(CHAT)?.kind, "browser");
});

test("an answer picked, an emptied text and words being spoken hold the panel too, not what is in the chat itself", () => {
  const inUse = (html: string): boolean => {
    host.innerHTML = html;
    return sidePanelInUse();
  };
  assert.ok(inUse(`<div class="task-card"><input type="radio" checked data-typed></div>`));
  assert.ok(!inUse(`<div class="task-card"><input type="radio" checked></div>`), "picked by the card itself");
  assert.ok(inUse(`<textarea data-typed data-unsaved></textarea>`));
  assert.ok(inUse(`<div class="chat-composer" data-in-use="true"></div>`));
  assert.ok(!inUse(`<div class="chat-main"><div class="chat-composer" data-in-use="true"></div></div>`));
  assert.ok(!inUse(`<div data-kept><input data-typed value="a search"></div>`));
});
