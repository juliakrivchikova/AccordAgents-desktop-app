import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import { ChatMessageItem } from "./chat-message-item";
import { DREW, chatMessage } from "./chat-sessions-fixtures.test";
import { itemProps } from "./chat-sessions-view.test-helpers";

async function renderRow(overrides: Partial<ChatMessageItemProps> = {}): Promise<{
  article: HTMLElement;
  button: (label: string) => HTMLButtonElement;
  done: () => Promise<void>;
}> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const message = chatMessage("reply-1", "participant", 3, { participantId: DREW.id, participantLabel: "drew", content: "Done.", status: "done" });
  await act(async () => root.render(<TooltipProvider><ChatMessageItem {...itemProps(message)} {...overrides} /></TooltipProvider>));
  return {
    article: host.querySelector<HTMLElement>("article")!,
    button: (label) => host.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`)!,
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    }
  };
}

const tooltipText = (): string | undefined => document.querySelector("[role='tooltip']")?.textContent ?? undefined;
const pointer = (target: Element, type: string): void => {
  target.dispatchEvent(new window.MouseEvent(type, { bubbles: true }));
};
/** Lets the timers queued so far run: the popups mount a task after the pointer or the focus comes. */
const nextTask = (): Promise<void> => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test("a row's toolbar tooltips mount when the pointer comes to the row, and wait their delay", async () => {
  const row = await renderRow();
  // Radix's trigger marks its button; the bare button of a row nobody pointed at has none.
  assert.equal(row.button("Copy message").getAttribute("data-state"), null, "no tooltip mounted for a row scrolled past");

  // React's onPointerEnter comes from pointerover.
  await act(async () => pointer(row.article, "pointerover"));
  await nextTask();
  assert.equal(row.button("Copy message").getAttribute("data-state"), "closed", "mounted once the pointer is on the row");
  await act(async () => pointer(row.button("Copy message"), "pointermove"));
  assert.equal(tooltipText(), undefined, "not at once");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
  assert.match(tooltipText() ?? "", /Copy message/, "after the delay");
  await row.done();
});

test("Tab onto a row's toolbar keeps the focus on the button it reached, with its tooltip", async () => {
  const row = await renderRow();
  await act(async () => row.button("Copy message").focus());
  await nextTask();
  const focused = document.activeElement as HTMLElement | null;
  assert.equal(focused?.getAttribute("aria-label"), "Copy message", "the focus stays on Copy message");
  assert.equal(focused?.isConnected, true);
  assert.equal(focused?.getAttribute("data-state") !== null, true, "now a tooltip trigger");
  assert.match(tooltipText() ?? "", /Copy message/, "its tooltip shows at once, as on focus before");
  await row.done();
});

test("a press on a row the pointer enters as it starts ends on the button it began on, and runs its action", async () => {
  const opened: string[] = [];
  const row = await renderRow({ onOpenThread: (id) => opened.push(id) });
  const pressed = row.button("Reply in thread");
  // A tap, or a click on a row scrolled under a still pointer: the pointer
  // enters the row in the same task the press starts, and the press focuses its button.
  await act(async () => {
    pointer(row.article, "pointerover");
    pointer(pressed, "pointerdown");
    pressed.focus();
  });
  await nextTask();
  // Compared by identity: printing two jsdom elements in a failure's diff never ends.
  assert.ok(row.button("Reply in thread") === pressed, "the pressed button is not drawn anew before the press ends");

  await act(async () => {
    pointer(pressed, "pointerup");
    pressed.click();
  });
  assert.deepEqual(opened, ["reply-1"], "the click runs the button's action");
  await nextTask();
  const mounted = row.button("Reply in thread");
  assert.notEqual(mounted.getAttribute("data-state"), null, "the popups mount once the press is over");
  assert.ok(document.activeElement === mounted, "the focus the press gave stays on its button");
  await row.done();
});

test("a click on Add reaction in a row nobody pointed at opens the picker", async () => {
  const row = await renderRow();
  // A screen reader's click comes with no pointer and may move no focus.
  await act(async () => row.button("Add reaction").click());
  assert.ok(document.querySelector(".chat-reaction-picker"), "the picker is open");
  await row.done();
});
