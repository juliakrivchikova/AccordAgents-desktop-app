import assert from "node:assert/strict";
import test from "node:test";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useStopsInSight, useTextStops } from "./artifact-changes";
import { StepArrows } from "./step-arrows";

/** A text with a stop every 1000px, and a view 400px high over it. */
const STOPS = ["a", "b", "c"];
let scrolled = 0;

const Text = ({ of }: { of?: string }): JSX.Element => {
  const area = useRef<HTMLDivElement>(null);
  const stops = useTextStops(area, "stop:", { of });
  const { standing, ...sight } = useStopsInSight(stops);
  return (
    <TooltipProvider>
      <StepArrows previous="Previous" next="Next" {...sight} onStep={stops.step} />
      <output>{standing ?? "none"}</output>
      <div ref={area} data-view="">{STOPS.map((id, index) => <p key={id} data-mark={`stop:${id}`} data-top={100 + index * 1000} />)}</div>
    </TooltipProvider>
  );
};

test("the arrows lead to each stop in turn and are dim past the first and the last; scrolled away, they go on from what is on screen", async () => {
  const { getBoundingClientRect, scrollIntoView } = Element.prototype;
  Object.assign(window, { requestAnimationFrame: (run: () => void) => setTimeout(run, 0), cancelAnimationFrame: clearTimeout });
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.dataset.top ? new DOMRect(0, Number(this.dataset.top) - scrolled, 10, 20) : new DOMRect(0, 0, 500, 400);
  };
  Element.prototype.scrollIntoView = function (this: HTMLElement) { scrollTo(Math.max(0, Number(this.dataset.top) - 190)); };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const arrows = (): HTMLButtonElement[] => [...host.querySelectorAll("button")];
  const read = (): string => `${arrows().map((arrow) => (arrow.getAttribute("aria-disabled") === "true" ? "-" : "+")).join("")} ${host.querySelector("output")!.textContent}`;
  const scrollTo = (to: number): void => { scrolled = to; host.querySelector("[data-view]")!.dispatchEvent(new Event("scroll")); };
  const after = async (doing: () => void): Promise<string> => { await act(async () => { doing(); await new Promise((resolve) => setTimeout(resolve, 20)); }); return read(); };
  const press = (index: number): Promise<string> => after(() => { arrows()[index]!.focus(); arrows()[index]!.click(); });
  const scroll = (to: number): Promise<string> => after(() => scrollTo(to));
  try {
    await act(async () => root.render(<Text />));
    assert.equal(read(), "-+ none");
    assert.deepEqual([await press(0), await press(1), await press(1), await press(1)], ["-+ none", "-+ 1", "++ 2", "+- 3"]);
    assert.ok(document.activeElement === arrows()[1], "at the end the arrow keeps the focus");
    assert.deepEqual([await press(1), await press(0)], ["+- 3", "++ 2"]);
    assert.deepEqual([await scroll(1500), await press(0), await scroll(0), await scroll(2500)], ["++ none", "++ 2", "-+ none", "+- none"]);
    assert.equal(await press(0), "+- 3");
    assert.equal(await after(() => root.render(<Text of="v2" />)), "++ none", "in the next text she stands nowhere yet");
  } finally {
    Object.assign(Element.prototype, { getBoundingClientRect, scrollIntoView });
    await act(async () => root.unmount());
    host.remove();
  }
});
