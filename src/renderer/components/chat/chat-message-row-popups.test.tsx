import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatMessageItem } from "./chat-message-item";
import { DREW, chatMessage } from "./chat-sessions-fixtures.test";
import { itemProps } from "./chat-sessions-view.test-helpers";

async function renderRow(): Promise<{ article: HTMLElement; copyButton: () => HTMLButtonElement; done: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const message = chatMessage("reply-1", "participant", 3, { participantId: DREW.id, participantLabel: "drew", content: "Done.", status: "done" });
  await act(async () => root.render(<TooltipProvider><ChatMessageItem {...itemProps(message)} /></TooltipProvider>));
  return {
    article: host.querySelector<HTMLElement>("article")!,
    copyButton: () => host.querySelector<HTMLButtonElement>("button[aria-label='Copy message']")!,
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    }
  };
}

const tooltipText = (): string | undefined => document.querySelector("[role='tooltip']")?.textContent ?? undefined;

test("a row's toolbar tooltips mount when the pointer comes to the row, and wait their delay", async () => {
  const row = await renderRow();
  // Radix's trigger marks its button; the bare button of a row nobody pointed at has none.
  assert.equal(row.copyButton().getAttribute("data-state"), null, "no tooltip mounted for a row scrolled past");

  // React's onPointerEnter comes from pointerover.
  await act(async () => row.article.dispatchEvent(new window.MouseEvent("pointerover", { bubbles: true })));
  assert.equal(row.copyButton().getAttribute("data-state"), "closed", "mounted once the pointer is on the row");
  await act(async () => row.copyButton().dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true })));
  assert.equal(tooltipText(), undefined, "not at once");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
  assert.match(tooltipText() ?? "", /Copy message/, "after the delay");
  await row.done();
});

test("Tab onto a row's toolbar keeps the focus on the button it reached, with its tooltip", async () => {
  const row = await renderRow();
  const reached = row.copyButton();
  await act(async () => reached.focus());
  const focused = document.activeElement as HTMLElement | null;
  assert.equal(focused?.getAttribute("aria-label"), "Copy message", "the focus stays on Copy message");
  assert.equal(focused?.isConnected, true);
  assert.equal(focused?.getAttribute("data-state") !== null, true, "now a tooltip trigger");
  assert.match(tooltipText() ?? "", /Copy message/, "its tooltip shows at once, as on focus before");
  await row.done();
});
