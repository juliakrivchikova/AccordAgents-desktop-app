import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setActiveLocale } from "../../../shared/i18n";
import { ROW_RESIZED } from "../chat/chat-timeline-row-resize";
import { InlineVisualization } from "./inline-visualization";

const mount = async (messageId: string) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<TooltipProvider><InlineVisualization path="/chart.html" messageId={messageId} /></TooltipProvider>); });
  const frame = host.querySelector("iframe")!;
  // jsdom lays nothing out: a report is taken for the width the frame has.
  Object.defineProperty(frame, "clientWidth", { value: 700 });
  return {
    host,
    frame,
    says: (data: object, source: Window | null = frame.contentWindow) => act(() => { window.dispatchEvent(new MessageEvent("message", { data, source })); }),
    unmount: () => { act(() => root.unmount()); host.remove(); }
  };
};

test.before(() => { window.consensus = { ...window.consensus, readVisualization: async () => "<p>Chart</p>" }; });

test("scrolling inside the frame reaches the chat around it; a press there is no press of the app's", async (t) => {
  const { host, says, unmount } = await mount("input");
  t.after(unmount);
  const seen: string[] = [];
  const pressed = () => seen.push("press");
  // As the dictation listens: a page must not end a recording.
  window.addEventListener("pointerdown", pressed, true);
  t.after(() => window.removeEventListener("pointerdown", pressed, true));
  host.addEventListener("wheel", () => seen.push("wheel"));
  host.addEventListener(ROW_RESIZED, (event) => seen.push((event as CustomEvent<number>).detail > 0 ? "opened" : "grew"));
  says({ type: "visualization-scroll" });
  says({ type: "visualization-scroll" }, window);
  says({ type: "visualization-height", width: 700, height: 300 });
  says({ type: "visualization-press" });
  says({ type: "visualization-height", width: 700, height: 500 });
  assert.deepEqual(seen, ["wheel", "grew", "opened"]);
});

test("a visualization scrolled away and back starts at the height it had, and tells its row of a new one", async (t) => {
  const first = await mount("height");
  assert.equal(first.frame.style.height, "240px");
  let resized = 0;
  first.host.addEventListener(ROW_RESIZED, () => { resized += Number(first.frame.style.height === "410px"); });
  // On a display scaled to 150% the frame rounds its own width up.
  first.says({ type: "visualization-height", width: 701, height: 410 });
  first.says({ type: "visualization-height", width: 1200, height: 300 });
  assert.equal(resized, 1, "told once the frame has its height, not for a report of another width");
  first.unmount();
  const second = await mount("height");
  t.after(second.unmount);
  assert.equal(second.frame.style.height, "410px");
});

test("a new language reaches an open frame without drawing it again, which would lose what the reader did in it", async (t) => {
  const { frame, unmount } = await mount("language");
  t.after(() => { unmount(); setActiveLocale("en"); });
  const drawn = frame.getAttribute("srcdoc");
  const sent: { notices: Record<string, string> }[] = [];
  frame.contentWindow!.postMessage = (data: (typeof sent)[number]) => { sent.push(data); };
  act(() => setActiveLocale("zh-TW"));
  assert.equal(frame.getAttribute("srcdoc"), drawn);
  assert.equal(sent.length, 1);
  for (const words of Object.values(sent[0]!.notices)) assert.match(words, /\p{Script=Han}/u);
});
