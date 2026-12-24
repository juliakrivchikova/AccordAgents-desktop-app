import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskBoard } from "../../../../shared/tasks";
import { BoardSettingsDialog } from "./board-settings";

/** What the tests of Board settings share. */

export const noop = (): void => undefined;
// The kit's tabs and switches animate with it.
globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback): number => setTimeout(() => callback(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame ??= (handle: number): void => clearTimeout(handle);
export const board = { ...defaultTaskBoard("/work/app"), fields: [{ id: "size", name: "Size", kind: "list" as const, values: ["S", "M"], onCards: true }] };

export async function mounted(node: JSX.Element): Promise<{ host: HTMLDivElement; root: Root; done: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<TooltipProvider>{node}</TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return { host, root, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

export function typeInto(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function asked(): { requests: HubTasksRequest[] } {
  const requests: HubTasksRequest[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      requests.push(request);
      return { ok: true, value: { ...board, id: "t-1", title: "x", labels: {} } };
    }
  };
  return { requests };
}

/** An open settings dialog on one of its sections, and what was asked of the server. */
export async function openSettings(own: TaskBoard, section: number) {
  const { requests } = asked();
  const view = await mounted(<BoardSettingsDialog boards={[own]} onClose={noop} onSaved={noop} />);
  const dialog = document.querySelector<HTMLElement>("[data-testid=tasks-board-settings]")!;
  const saveButton = dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-save]")!;
  await act(async () => { dialog.querySelectorAll<HTMLElement>("[role=tab]")[section]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); });
  return {
    dialog, saveButton, done: view.done,
    press: (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); }),
    save: async () => {
      await act(async () => saveButton.click());
      return requests.find((request) => request.action === "board-update") as Extract<HubTasksRequest, { action: "board-update" }>;
    }
  };
}
