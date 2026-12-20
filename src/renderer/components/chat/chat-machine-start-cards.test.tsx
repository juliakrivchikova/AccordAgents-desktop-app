// A virtual machine's start card above the composer (mockups v16 D1, D9):
// Submit answers the option chosen, «Remove machine…» asks first and removes
// only on its own confirmation.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { MachineStartsView } from "../../../shared/machineDiskKey";
import { ChatMachineStartCards } from "./chat-machine-start-cards";

const VIEW: MachineStartsView = {
  requests: [{ requestId: "r1", deviceId: "dev-lena", machineName: "Lena", requestedAt: "2026-12-20T09:41:00.000Z", address: "85.12.4.7",
    addressChanged: true, lastAddress: "85.12.4.3", startHash: "h1", machineId: "m-lena", online: false }],
  events: [{ eventId: "e1", deviceId: "dev-lena", machineName: "Lena", kind: "copy-while-running", at: "2026-12-20T09:42:00.000Z", address: "85.12.4.9" }]
};

async function mount(): Promise<{ calls: string[][]; host: HTMLElement; click: (element: Element | null | undefined) => Promise<void>; unmount: () => void }> {
  const calls: string[][] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    confirmMachineStart: async (...args: string[]) => { calls.push(["confirm", ...args]); },
    dismissMachineKeyEvent: async (...args: string[]) => { calls.push(["dismiss", ...args]); },
    removeMachineByDevice: async (...args: string[]) => { calls.push(["remove", ...args]); }
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<TooltipProvider><ChatMachineStartCards view={VIEW} /></TooltipProvider>); });
  const click = async (element: Element | null | undefined): Promise<void> => {
    assert.ok(element, "the control is there");
    await act(async () => { (element as HTMLElement).click(); });
  };
  return { calls, host, click, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

test("Confirm the start sends this start's answer; Got it reads the copy's event", async () => {
  const ui = await mount();
  const start = ui.host.querySelector('[data-testid="machine-start-card"]');
  assert.match(start?.textContent ?? "", /Confirm the start of “Lena”\?/);
  assert.match(start?.textContent ?? "", /a new network \(last time 85\.12\.4\.3\)/);
  await ui.click(start?.querySelector(".chat-approval-submit"));
  await ui.click(ui.host.querySelector('[data-testid="machine-copy-card"] .chat-approval-submit'));
  assert.deepEqual(ui.calls, [["confirm", "r1", "h1"], ["dismiss", "e1"]]);
  ui.unmount();
});

test("Remove machine… asks first, says the VM cannot erase its disk while it is not connected, and removes on Remove only", async () => {
  const ui = await mount();
  const start = ui.host.querySelector('[data-testid="machine-start-card"]');
  await ui.click(start?.querySelectorAll(".chat-approval-option")[1]);
  await ui.click(start?.querySelector(".chat-approval-submit"));
  assert.deepEqual(ui.calls, [], "nothing is removed before the question is answered");
  const dialog = document.querySelector('[data-testid="machine-start-card-remove"]');
  assert.match(dialog?.textContent ?? "", /Remove “Lena”\?/);
  assert.match(dialog?.textContent ?? "", /not connected now, so it cannot erase its disk itself/);
  await ui.click(document.querySelector('[data-testid="machine-start-card-remove-confirm"]'));
  assert.deepEqual(ui.calls, [["remove", "dev-lena"]]);
  ui.unmount();
});
