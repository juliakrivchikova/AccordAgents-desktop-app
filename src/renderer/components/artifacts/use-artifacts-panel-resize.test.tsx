import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { ARTIFACT_PANEL_DEFAULT_WIDTH, ARTIFACTS_PANEL_WIDTH_STORAGE_KEY, CHAT_MAIN_MIN_WIDTH } from "../../lib/chat-split-sizing";
import { useArtifactsPanelResize } from "./use-artifacts-panel-resize";

// A container whose width the test sets, with a ResizeObserver the test fires.
let containerWidth = 2268;
const observers: Array<() => void> = [];
class TestResizeObserver {
  private readonly callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
  }
  observe(): void {
    observers.push(this.callback);
  }
  unobserve(): void {}
  disconnect(): void {
    observers.splice(observers.indexOf(this.callback), 1);
  }
}

function Harness(): JSX.Element {
  const resize = useArtifactsPanelResize();
  return (
    <div ref={(node) => {
      if (node) node.getBoundingClientRect = () => ({ width: containerWidth, right: containerWidth }) as DOMRect;
    }}>
      <div
        ref={(node) => {
          (resize.panelRef as { current: HTMLDivElement | null }).current = node;
          if (node) node.getBoundingClientRect = () => ({ width: resize.panelWidth, right: containerWidth }) as DOMRect;
        }}
        data-testid="panel"
        style={{ width: `${resize.panelWidth}px` }}
      >
        <div role="separator" tabIndex={0} aria-valuemax={resize.limits.max} onPointerDown={resize.startResize}
          onKeyDown={resize.resizeWithKeyboard} onDoubleClick={resize.resetWidth} />
      </div>
    </div>
  );
}

test("the artifact panel reaches the container minus the main minimum and gets it back after a squeeze", async () => {
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const panel = (): HTMLElement => host.querySelector("[data-testid=panel]") as HTMLElement;
  const separator = (): HTMLElement => host.querySelector("[role=separator]") as HTMLElement;
  const resizeContainer = async (width: number): Promise<void> => {
    containerWidth = width;
    await act(async () => { for (const notify of [...observers]) notify(); });
  };
  try {
    containerWidth = 2268;
    await act(async () => { root.render(<Harness />); });
    // The range comes from the container, not the window, from the first frame on.
    assert.equal(separator().getAttribute("aria-valuemax"), String(2268 - CHAT_MAIN_MIN_WIDTH));

    await act(async () => {
      separator().dispatchEvent(new window.KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    assert.equal(panel().style.width, `${2268 - CHAT_MAIN_MIN_WIDTH}px`);

    // Opening the sidebar squeezes the panel; closing it brings the chosen width back.
    await resizeContainer(1948);
    assert.equal(panel().style.width, `${1948 - CHAT_MAIN_MIN_WIDTH}px`);
    assert.equal(separator().getAttribute("aria-valuemax"), String(1948 - CHAT_MAIN_MIN_WIDTH));
    await resizeContainer(2268);
    assert.equal(panel().style.width, `${2268 - CHAT_MAIN_MIN_WIDTH}px`);

    // A reset while squeezed asks for the default width, not for the squeezed one.
    await resizeContainer(520);
    await act(async () => {
      separator().dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    });
    assert.equal(panel().style.width, "234px");
    await resizeContainer(2268);
    assert.equal(panel().style.width, `${ARTIFACT_PANEL_DEFAULT_WIDTH}px`);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.ResizeObserver = previousObserver;
    window.localStorage.removeItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY);
  }
});

test("the artifact panel remembers a resized width across remounts without saving squeezed widths", async () => {
  window.localStorage.removeItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY);
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  let root = createRoot(host);
  const panel = (): HTMLElement => host.querySelector("[data-testid=panel]") as HTMLElement;
  const separator = (): HTMLElement => host.querySelector("[role=separator]") as HTMLElement;
  try {
    containerWidth = 1400;
    await act(async () => { root.render(<Harness />); });
    await act(async () => {
      separator().dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    const widened = ARTIFACT_PANEL_DEFAULT_WIDTH + 16;
    assert.equal(panel().style.width, `${widened}px`);

    // Squeezing the container clamps display width without overwriting the saved preference.
    containerWidth = 520;
    await act(async () => { for (const notify of [...observers]) notify(); });
    assert.equal(panel().style.width, "234px");

    await act(async () => { root.unmount(); });
    containerWidth = 1400;
    root = createRoot(host);
    await act(async () => { root.render(<Harness />); });
    assert.equal(panel().style.width, `${widened}px`);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.ResizeObserver = previousObserver;
    window.localStorage.removeItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY);
  }
});

test("a second pointer does not interrupt or overwrite an active resize drag", async () => {
  window.localStorage.removeItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY);
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const panel = (): HTMLElement => host.querySelector("[data-testid=panel]") as HTMLElement;
  const separator = (): HTMLElement => host.querySelector("[role=separator]") as HTMLElement;
  const pointerEvent = (type: string, pointerId: number, clientX: number): Event => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    return event;
  };
  try {
    containerWidth = 1400;
    await act(async () => { root.render(<Harness />); });
    separator().setPointerCapture = () => undefined;

    await act(async () => {
      separator().dispatchEvent(pointerEvent("pointerdown", 1, 940));
      window.dispatchEvent(pointerEvent("pointermove", 1, 870)); // 1400 - 870 = 530
      separator().dispatchEvent(pointerEvent("pointerdown", 2, 640)); // second pointerdown on resizer -> ignored
      window.dispatchEvent(pointerEvent("pointermove", 2, 640)); // second pointer -> ignored
      window.dispatchEvent(pointerEvent("pointerup", 2, 640)); // second pointer -> ignored
    });
    assert.equal(panel().style.width, "530px");
    assert.equal(window.localStorage.getItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY), null, "first pointer still dragging");

    await act(async () => {
      window.dispatchEvent(pointerEvent("pointermove", 1, 860)); // 1400 - 860 = 540
      window.dispatchEvent(pointerEvent("pointerup", 1, 860));
    });
    assert.equal(panel().style.width, "540px");
    assert.equal(window.localStorage.getItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY), "540");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.ResizeObserver = previousObserver;
    window.localStorage.removeItem(ARTIFACTS_PANEL_WIDTH_STORAGE_KEY);
  }
});
