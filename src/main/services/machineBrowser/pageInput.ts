import { INPUT_MODIFIER, type PageEditCommand, type PageInput } from "../../../shared/pageView";
import type { ChromeTab } from "./chromeTab";
import type { Workshop } from "./workshop";

/** The next waits for the one before, but not for a page that hangs or a
 *  dialog a click raised. */
const STEP_WAIT_MS = 500;
/** What she pastes gets this long to the machine's clipboard: a large picture takes a while. */
const CLIPBOARD_WAIT_MS = 15_000;
const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;
/** The bit of `buttons` for each. */
const HELD: ReadonlyArray<[bit: number, button: typeof BUTTONS[number]]> = [[1, "left"], [2, "right"], [4, "middle"]];
const EDIT_KEYS: Record<PageEditCommand, { key: string; code: string; keyCode: number }> = {
  copy: { key: "c", code: "KeyC", keyCode: 67 }, cut: { key: "x", code: "KeyX", keyCode: 88 },
  paste: { key: "v", code: "KeyV", keyCode: 86 }, selectAll: { key: "a", code: "KeyA", keyCode: 65 }
};

type Step = { input: PageInput; image?: Buffer } | { work(): Promise<unknown> };

/** Whether it was done, and in time. */
async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work.then(() => true, () => false), new Promise<boolean>((resolve) => { timer = setTimeout(resolve, ms, false); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the User does on a machine's page, in the order she did it. */
export class PageInputQueue {
  private readonly steps: Step[] = [];
  private running = false;
  /** Something that takes long is on its way to the page. */
  private held = false;

  constructor(private readonly tab: ChromeTab, private readonly workshop: Workshop) {}

  add(input: PageInput, bytes: Uint8Array): void {
    // Scrolling goes on meanwhile.
    if (this.held && input.type === "wheel") return void this.play(input).catch(() => undefined);
    const last = this.steps.at(-1);
    const before = last && "input" in last ? last.input : undefined;
    // Several moves, or turns of the wheel, that wait are one.
    if (before?.type === "wheel" && input.type === "wheel" && before.modifiers === input.modifiers) {
      this.steps[this.steps.length - 1] = { input: { ...input, dx: before.dx + input.dx, dy: before.dy + input.dy } };
    } else if (before?.type === "mouse" && before.action === "move" && input.type === "mouse" && input.action === "move") this.steps[this.steps.length - 1] = { input };
    else this.steps.push({ input, ...(bytes.length ? { image: Buffer.from(bytes) } : {}) });
    if (!this.running) void this.run();
  }

  /** What she does next waits for this. */
  hold<T>(work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.steps.push({ work: () => work().then(resolve, reject) });
      if (!this.running) void this.run();
    });
  }

  /** This takes its turn among what she does, and no longer than any of it. */
  among(work: () => Promise<unknown>): void {
    void this.hold(() => within(STEP_WAIT_MS, work()));
  }

  private async run(): Promise<void> {
    this.running = true;
    for (let step = this.steps.shift(); step; step = this.steps.shift()) {
      if ("work" in step) {
        this.held = true;
        await step.work();
        this.held = false;
        continue;
      }
      const { input, image } = step;
      if (input.type === "paste" && !await within(CLIPBOARD_WAIT_MS, this.workshop.putOnClipboard({ text: input.text, html: input.html, ...(image ? { image } : {}) }))) continue;
      await within(STEP_WAIT_MS, this.play(input));
    }
    this.running = false;
  }

  private async play(input: PageInput): Promise<void> {
    // A click or a key may lead the page elsewhere.
    if (input.type !== "wheel" && !(input.type === "mouse" && input.action === "move")) this.tab.actedOn("user");
    switch (input.type) {
      case "mouse": {
        const { x, y, buttons, modifiers } = input;
        const held = HELD.find(([bit]) => buttons & bit)?.[1] ?? "none";
        await this.tab.send("Input.dispatchMouseEvent", {
          type: input.action === "down" ? "mousePressed" : input.action === "up" ? "mouseReleased" : "mouseMoved",
          x, y, buttons, modifiers, button: input.action === "move" ? held : BUTTONS[input.button] ?? "none", clickCount: input.clicks
        });
        return;
      }
      case "wheel": {
        const { x, y, dx, dy, modifiers } = input;
        await this.tab.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy, modifiers });
        return;
      }
      case "key": {
        const { down, key, code, keyCode, location, repeat, modifiers, text, commands } = input;
        await this.tab.send("Input.dispatchKeyEvent", {
          type: !down ? "keyUp" : text === undefined ? "rawKeyDown" : "keyDown", key, code, windowsVirtualKeyCode: keyCode, location, modifiers, autoRepeat: repeat,
          ...(text === undefined ? {} : { text, unmodifiedText: text }), ...(commands ? { commands } : {})
        });
        return;
      }
      case "compose": {
        const { length } = input.text;
        await this.tab.send("Input.imeSetComposition", { text: input.text, selectionStart: length, selectionEnd: length });
        return;
      }
      case "text": await this.tab.send("Input.insertText", { text: input.text }); return;
      case "paste": return this.edit("paste");
      case "edit": return this.edit(input.command);
    }
  }

  /** The key a page of this system knows, with what it does. */
  private async edit(command: PageEditCommand): Promise<void> {
    const { keyCode, ...key } = EDIT_KEYS[command];
    const event = { ...key, windowsVirtualKeyCode: keyCode, modifiers: INPUT_MODIFIER.ctrl };
    await this.tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event, commands: [command] });
    await this.tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }
}
