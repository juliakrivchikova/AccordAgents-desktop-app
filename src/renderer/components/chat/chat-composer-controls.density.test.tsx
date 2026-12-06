import assert from "node:assert/strict";
import test from "node:test";
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { act, create } from "react-test-renderer";
import { chatAccessModeSet, chatAccessOptions } from "../../../shared/chatAccessModes";
import { ClipboardTextIcon, EyeIcon, LockSimpleIcon, PencilLineIcon, ShieldCheckIcon, ShieldSlashIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { accessIcon, ComposerControlIcon } from "./chat-access-controls";
import { COMPOSER_DENSITY, useComposerDensity } from "./use-composer-density";
import { textOf } from "./chat-composer-controls.test-helpers";

test("in a narrow composer a mode turns into its own icon whose name stays for screen readers", () => {
  const icons: Record<string, unknown> = { Manual: LockSimpleIcon, "Accept edits": PencilLineIcon, Plan: ClipboardTextIcon, Auto: ShieldCheckIcon,
    "Bypass permissions": ShieldSlashIcon, "Ask for approval": PencilLineIcon, "Approve for me": ShieldCheckIcon, "Full Access": ShieldSlashIcon,
    Default: LockSimpleIcon, "Accept-edits mode": PencilLineIcon, "Auto mode": ShieldCheckIcon, "Plan mode": ClipboardTextIcon, "Skip permissions": ShieldSlashIcon };
  for (const option of [...chatAccessOptions("claude-code"), ...chatAccessOptions("codex-cli"), ...chatAccessOptions("gemini-cli")]) {
    assert.equal(accessIcon(option), icons[option.label], `${option.label}'s icon`);
  }
  assert.equal(accessIcon(chatAccessModeSet("codex-cli").options.find((option) => option.id === "read-only")), EyeIcon, "Read Only");
  assert.equal(accessIcon(undefined), SlidersHorizontalIcon, "Custom");
  let renderer: ReturnType<typeof create> | undefined;
  act(() => { renderer = create(<ComposerControlIcon icon={accessIcon(chatAccessOptions("claude-code")[0])} label="Manual" />); });
  assert.equal(textOf(renderer!.root), "Manual", "the name for screen readers");
  act(() => renderer!.unmount());
});

test("narrow controls step down one level at a time until they fit, and measure again when their row narrows, widens or what they say changes", async () => {
  // How wide the controls are at each level, and how wide their row lets them be.
  const contentAt = [300, 270, 240, 210, 180, 160, 140];
  let available = 400;
  const watching = new Set<{ callback: (entries: Array<{ contentRect: { width: number } }>) => void; targets: Element[] }>();
  // The row's observer (the toolbar) and the controls' own.
  const observed = (entries: Array<{ contentRect: { width: number } }>): void => {
    for (const item of watching) if (item.targets.some((target) => target.classList.contains("chat-composer-toolbar"))) item.callback(entries);
  };
  const ownObserved = (): void => {
    for (const item of watching) if (item.targets.some((target) => !target.classList.contains("chat-composer-toolbar"))) item.callback([]);
  };
  const globals = globalThis as unknown as { ResizeObserver?: unknown };
  const previousObserver = globals.ResizeObserver;
  globals.ResizeObserver = class {
    private readonly item: { callback: (entries: Array<{ contentRect: { width: number } }>) => void; targets: Element[] };
    constructor(callback: (entries: Array<{ contentRect: { width: number } }>) => void) { this.item = { callback, targets: [] }; watching.add(this.item); }
    observe(target: Element): void { this.item.targets.push(target); }
    disconnect(): void { watching.delete(this.item); }
  };
  const proto = HTMLDivElement.prototype as unknown as Record<string, unknown>;
  const scroll = Object.getOwnPropertyDescriptor(proto, "scrollWidth");
  const client = Object.getOwnPropertyDescriptor(proto, "clientWidth");
  Object.defineProperty(proto, "scrollWidth", { configurable: true, get(this: HTMLElement) { return this.dataset.density ? contentAt[Number(this.dataset.density)] : 0; } });
  Object.defineProperty(proto, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.dataset.density ? Math.min(available, contentAt[Number(this.dataset.density)]!) : 0; } });
  function Probe(props: { content: string }): JSX.Element {
    const ref = useRef<HTMLDivElement>(null);
    const density = useComposerDensity(ref, props.content);
    return <div className="chat-composer-toolbar"><div ref={ref} data-density={String(density)} /></div>;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const density = (): number => Number(host.querySelector("[data-density]")?.getAttribute("data-density"));
  const resize = async (width: number): Promise<void> => {
    available = width;
    await act(async () => { observed([{ contentRect: { width } }]); });
  };
  try {
    await act(async () => { root.render(<Probe content="a" />); });
    assert.equal(density(), 0, "it fits: every control by its name");
    await resize(400);
    await resize(250);
    assert.equal(density(), 2, "narrowed from the fullest form: two steps to fit");
    await resize(400);
    assert.equal(density(), 0, "widened: back to every control by its name");
    await resize(100);
    assert.equal(density(), COMPOSER_DENSITY.modelShortened, "never past the last level");
    await resize(250);
    await act(async () => { root.render(<Probe content="b" />); });
    assert.equal(density(), 2, "new content measured again from the fullest form");
  } finally {
    act(() => root.unmount());
    host.remove();
    globals.ResizeObserver = previousObserver;
    if (scroll) Object.defineProperty(proto, "scrollWidth", scroll); else delete proto.scrollWidth;
    if (client) Object.defineProperty(proto, "clientWidth", client); else delete proto.clientWidth;
  }
});

test("a composer rendered again with nothing new for its controls (a streamed token) never measures them", async () => {
  // Reading the controls' size forces a layout of the whole page; a running
  // turn renders the composer for every token it streams.
  const contentAt = [300, 270, 240, 210, 180, 160, 140];
  let available = 250;
  let reads = 0;
  const watching = new Set<{ callback: (entries: Array<{ contentRect: { width: number } }>) => void; targets: Element[] }>();
  // The row's observer (the toolbar) and the controls' own.
  const observed = (entries: Array<{ contentRect: { width: number } }>): void => {
    for (const item of watching) if (item.targets.some((target) => target.classList.contains("chat-composer-toolbar"))) item.callback(entries);
  };
  const ownObserved = (): void => {
    for (const item of watching) if (item.targets.some((target) => !target.classList.contains("chat-composer-toolbar"))) item.callback([]);
  };
  const globals = globalThis as unknown as { ResizeObserver?: unknown };
  const previousObserver = globals.ResizeObserver;
  globals.ResizeObserver = class {
    private readonly item: { callback: (entries: Array<{ contentRect: { width: number } }>) => void; targets: Element[] };
    constructor(callback: (entries: Array<{ contentRect: { width: number } }>) => void) { this.item = { callback, targets: [] }; watching.add(this.item); }
    observe(target: Element): void { this.item.targets.push(target); }
    disconnect(): void { watching.delete(this.item); }
  };
  const proto = HTMLDivElement.prototype as unknown as Record<string, unknown>;
  const scroll = Object.getOwnPropertyDescriptor(proto, "scrollWidth");
  const client = Object.getOwnPropertyDescriptor(proto, "clientWidth");
  Object.defineProperty(proto, "scrollWidth", { configurable: true, get(this: HTMLElement) {
    if (!this.dataset.density) return 0;
    reads += 1;
    return contentAt[Number(this.dataset.density)];
  } });
  Object.defineProperty(proto, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.dataset.density ? Math.min(available, contentAt[Number(this.dataset.density)]!) : 0; } });
  function Probe(props: { content: string; token: number }): JSX.Element {
    const ref = useRef<HTMLDivElement>(null);
    const density = useComposerDensity(ref, props.content);
    return <div className="chat-composer-toolbar"><div ref={ref} data-density={String(density)} data-token={props.token} /></div>;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const density = (): number => Number(host.querySelector("[data-density]")?.getAttribute("data-density"));
  try {
    await act(async () => { root.render(<Probe content="a" token={0} />); });
    assert.equal(density(), 2, "fitted to its row once");
    const settled = reads;
    assert.ok(settled > 0, "measured when it first showed");
    for (let token = 1; token <= 50; token += 1) {
      await act(async () => { root.render(<Probe content="a" token={token} />); });
    }
    assert.equal(reads, settled, "fifty renders with the same controls: not one measure");
    assert.equal(density(), 2, "and the same density");
    // What still measures: new words in the controls, and a row of another width.
    await act(async () => { root.render(<Probe content="b" token={51} />); });
    assert.ok(reads > settled, "new content is measured");
    assert.equal(density(), 2, "new content fitted again");
    const beforeResize = reads;
    available = 400;
    await act(async () => { observed([{ contentRect: { width: 400 } }]); });
    await act(async () => { observed([{ contentRect: { width: 420 } }]); });
    assert.ok(reads > beforeResize, "a wider row is measured");
    assert.equal(density(), 0, "and fits every control by its name");
    // Something beside the controls takes width (a running turn's chip): the
    // row as wide as before, their own box narrower, clipping them.
    available = 250;
    await act(async () => { ownObserved(); });
    assert.equal(density(), 2, "clipped by a neighbour: compact until they fit");
    const fitted = reads;
    await act(async () => { ownObserved(); });
    assert.equal(reads, fitted + 1, "their box changing while they fit: one look, no step");
    assert.equal(density(), 2);
  } finally {
    act(() => root.unmount());
    host.remove();
    globals.ResizeObserver = previousObserver;
    if (scroll) Object.defineProperty(proto, "scrollWidth", scroll); else delete proto.scrollWidth;
    if (client) Object.defineProperty(proto, "clientWidth", client); else delete proto.clientWidth;
  }
});
