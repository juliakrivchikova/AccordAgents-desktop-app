import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ChatClassicOnly,
  ChatViewHeaderContext,
  ChatViewHeaderControls,
  ChatViewTitleMenu,
  type ChatViewHeaderState
} from "./chat-view-switch";

const noop = (): void => undefined;
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const byTestId = (id: string) => (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === id;

function renderHeader(state: ChatViewHeaderState | undefined): ReturnType<typeof create> {
  let renderer: ReturnType<typeof create> | undefined;
  // One DOM node for every ref: the icon button's tooltip anchors to it.
  const node = document.createElement("button");
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatViewHeaderContext.Provider value={state}>
          <ChatViewHeaderControls />
        </ChatViewHeaderContext.Provider>
      </TooltipProvider>,
      { createNodeMock: () => node }
    );
  });
  return renderer!;
}

test("an old chat's header has no view switch and no members button", () => {
  const renderer = renderHeader({ view: "classic" });
  assert.equal(renderer.toJSON(), null);
  act(() => renderer.unmount());
});

test("outside a chat view the header shows no view controls", () => {
  const renderer = renderHeader(undefined);
  assert.equal(renderer.toJSON(), null);
  act(() => renderer.unmount());
});

test("the sessions view's header has no text buttons: one icon toggles its side panel, with how many run; the main session's actions are in the title's menu", () => {
  let toggles = 0;
  const state: ChatViewHeaderState = {
    view: "sessions",
    mainSession: { id: "p-main", actions: () => [] },
    members: { runningCount: 2, open: false, onToggle: () => { toggles += 1; } }
  };
  const renderer = renderHeader(state);
  const root = renderer.root;
  const toggle = root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-members-button");
  assert.equal(toggle.props["aria-label"], "Side panel (2 running)");
  assert.equal(textOf(root.find(byTestId("chat-side-panel-badge"))), "2");
  assert.equal(textOf(toggle), "", "an icon, no text");
  act(() => toggle.props.onClick({ defaultPrevented: false, preventDefault: noop }));
  assert.equal(toggles, 1);
  act(() => renderer.unmount());

  const quiet = renderHeader({ ...state, members: { runningCount: 0, accordOpen: true, open: true, onToggle: noop } });
  assert.equal(quiet.root.findAll(byTestId("chat-side-panel-badge")).length, 0);
  assert.equal(quiet.root.findAll(byTestId("chat-side-panel-dot")).length, 1, "an open Accord puts a dot on it");
  act(() => quiet.unmount());

  const anchor = document.createElement("button");
  let menu: ReturnType<typeof create> | undefined;
  act(() => {
    menu = create(
      <TooltipProvider>
        <ChatViewHeaderContext.Provider value={state}>
          <ChatViewTitleMenu />
          <ChatClassicOnly><span data-testid="roster" /></ChatClassicOnly>
        </ChatViewHeaderContext.Provider>
      </TooltipProvider>,
      { createNodeMock: () => anchor }
    );
  });
  assert.equal(menu!.root.findAll(byTestId("roster")).length, 0, "the roster's popover is not in the sessions view");
  assert.equal(menu!.root.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-title-menu").length, 1, "a chevron by the title");
  act(() => menu!.unmount());
});
