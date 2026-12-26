import { INPUT_MODIFIER, type PageEditCommand, type PageInput } from "../../../shared/pageView";
import type { ChromeTab } from "./chromeTab";
import type { ClipboardContent, Workshop } from "./workshop";

/** The next waits for the one before, but not for a page that hangs or a
 *  dialog a click raised. */
const STEP_WAIT_MS = 500;
const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;
/** The bit of `buttons` for each. */
const HELD: ReadonlyArray<[bit: number, button: typeof BUTTONS[number]]> = [[1, "left"], [2, "right"], [4, "middle"]];
const EDIT_KEYS: Record<PageEditCommand, { key: string; code: string; keyCode: number }> = {
  copy: { key: "c", code: "KeyC", keyCode: 67 }, cut: { key: "x", code: "KeyX", keyCode: 88 },
  paste: { key: "v", code: "KeyV", keyCode: 86 }, selectAll: { key: "a", code: "KeyA", keyCode: 65 }
};

type Step = { input: PageInput; image?: Buffer };

/** What the User does on a machine's page, in the order she did it. */
export class PageInputQueue {
  private readonly steps: Step[] = [];
  private running = false;

  constructor(private readonly tab: ChromeTab, private readonly workshop: Workshop) {}

  add(input: PageInput, bytes: Uint8Array): void {
    const before = this.steps.at(-1)?.input;
    // Several moves, or turns of the wheel, that wait are one.
    if (before?.type === "wheel" && input.type === "wheel" && before.modifiers === input.modifiers) {
      this.steps[this.steps.length - 1] = { input: { ...input, dx: before.dx + input.dx, dy: before.dy + input.dy } };
    } else if (before?.type === "mouse" && before.action === "move" && input.type === "mouse" && input.action === "move") this.steps[this.steps.length - 1] = { input };
    else this.steps.push({ input, ...(bytes.length ? { image: Buffer.from(bytes) } : {}) });
    if (!this.running) void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    for (let step = this.steps.shift(); step; step = this.steps.shift()) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        this.play(step).catch(() => undefined),
        new Promise((resolve) => { timer = setTimeout(resolve, STEP_WAIT_MS); })
      ]);
      clearTimeout(timer);
    }
    this.running = false;
  }

  private async play({ input, image }: Step): Promise<void> {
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
      case "paste": return this.paste({ text: input.text, html: input.html, ...(image ? { image } : {}) });
      case "edit": return this.edit(input.command);
    }
  }

  private async paste(content: ClipboardContent): Promise<void> {
    await this.workshop.putOnClipboard(content);
    await this.edit("paste");
  }

  /** The key a page of this system knows, with what it does. */
  private async edit(command: PageEditCommand): Promise<void> {
    const { keyCode, ...key } = EDIT_KEYS[command];
    const event = { ...key, windowsVirtualKeyCode: keyCode, modifiers: INPUT_MODIFIER.ctrl };
    await this.tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event, commands: [command] });
    await this.tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }
}
