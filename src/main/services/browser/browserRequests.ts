import { homedir } from "node:os";
import type { BrowserColorScheme, BrowserCommand, BrowserPreferencesUpdate, BrowserServerCommand, BrowserSlot, BrowserViewport } from "../../../shared/browser";
import { expandHomeFolder } from "../../../shared/localFilePath";
import type { MachinePageAsk, PageInput, PagePoint } from "../../../shared/pageView";
import { boolean, fields, finite, oneOf, optional, string } from "./inputFields";

/** What the window asks of the browser, checked before anything acts on it. */

/** The largest side Chromium emulates (Emulation.setDeviceMetricsOverride). */
const VIEWPORT_MAX = 10_000_000;

export function readConversationId(value: unknown): string {
  const id = string(value, "conversationId");
  if (!/^[\w-]+$/.test(id)) throw new Error("\"conversationId\" is not a chat's id.");
  return id;
}

/** A machine of this computer's; none for the computer itself. */
export function readMachineId(value: unknown): string | undefined {
  return optional(value, "machineId", string);
}

/** An address as typed or named, with the home folder where it says `~`. */
export function readAddress(value: unknown, name: string): string {
  return expandHomeFolder(string(value, name).trim(), homedir());
}

export function readViewport(value: unknown): BrowserViewport | undefined {
  if (value === undefined || value === null) return undefined;
  const { width, height, mobile } = fields(value);
  const side = (item: unknown, name: string): number => {
    const size = Math.round(finite(item, name));
    if (size < 1 || size > VIEWPORT_MAX) throw new Error(`The ${name} must be from 1 to ${VIEWPORT_MAX}.`);
    return size;
  };
  return { width: side(width, "width"), height: side(height, "height"), mobile: mobile === true };
}

function readColorScheme(value: unknown): BrowserColorScheme | undefined {
  return optional(value, "colorScheme", (item, name) => oneOf(item, ["light", "dark"], name));
}

export function readBrowserCommand(value: unknown): BrowserCommand {
  const request = fields(value);
  switch (request.type) {
    case "new-tab": return { type: "new-tab", ...(request.url === undefined ? {} : { url: readAddress(request.url, "url") }) };
    case "close-tab":
    case "select-tab": return { type: request.type, tabId: string(request.tabId, "tabId") };
    case "open": return { type: "open", address: readAddress(request.address, "address"), reuseTab: request.reuseTab === true, machineId: readMachineId(request.machineId) };
    case "viewport": return { type: "viewport", viewport: readViewport(request.viewport) };
    case "color-scheme": return { type: "color-scheme", colorScheme: readColorScheme(request.colorScheme) };
    case "back":
    case "forward":
    case "reload":
    case "reload-uncached":
    case "stop":
    case "open-outside":
    case "dev-tools":
    case "pick-element":
    case "cancel-pick": return { type: request.type };
    default: throw new Error("\"type\" is not a browser command.");
  }
}

export function readServerCommand(value: unknown): BrowserServerCommand {
  const request = fields(value);
  switch (request.type) {
    case "start": return { type: "start", name: string(request.name, "name"), command: string(request.command, "command") };
    case "stop": return { type: "stop", name: string(request.name, "name") };
    case "auto-verify": return { type: "auto-verify", enabled: boolean(request.enabled, "enabled") };
    case "stop-all":
    case "create-config": return { type: request.type };
    default: throw new Error("\"type\" is not a browser command.");
  }
}

export function readPreferencesUpdate(value: unknown): BrowserPreferencesUpdate {
  const { linkTarget, keepCookies, membersMayUse, allowSite, forgetSite } = fields(value);
  return {
    ...(linkTarget === undefined ? {} : { linkTarget: oneOf(linkTarget, ["pane", "browser"], "linkTarget") }),
    ...(keepCookies === undefined ? {} : { keepCookies: boolean(keepCookies, "keepCookies") }),
    ...(membersMayUse === undefined ? {} : { membersMayUse: boolean(membersMayUse, "membersMayUse") }),
    ...(allowSite === undefined ? {} : { allowSite: string(allowSite, "allowSite") }),
    ...(forgetSite === undefined ? {} : { forgetSite: string(forgetSite, "forgetSite") })
  };
}

export function readSlot(value: unknown): BrowserSlot | undefined {
  if (value === undefined || value === null) return undefined;
  const slot = fields(value);
  return {
    conversationId: readConversationId(slot.conversationId),
    x: finite(slot.x, "x"),
    y: finite(slot.y, "y"),
    width: finite(slot.width, "width"),
    height: finite(slot.height, "height"),
    covered: boolean(slot.covered, "covered")
  };
}

const PAGE_INPUTS: ReadonlyArray<PageInput["type"]> = ["mouse", "wheel", "key", "compose", "text", "edit"];

/** Only its shape: the machine's Chrome reads what is in an input, as any page's. */
function readPoint(value: unknown): PagePoint {
  const { x, y } = fields(value);
  return { x: finite(x, "x"), y: finite(y, "y") };
}

/** Of files she dropped; one that is no file on this computer has none. */
export function readPaths(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((path): path is string => typeof path === "string" && path !== "") : [];
}

export function readMachinePageAsk(value: unknown): MachinePageAsk {
  const ask = fields(value);
  switch (ask.type) {
    case "seen": return { type: "seen", view: finite(ask.view, "view"), frame: finite(ask.frame, "frame") };
    case "picked": return { type: "picked", id: finite(ask.id, "id"), value: String(ask.value) };
    case "sign-in": return { type: "sign-in", id: finite(ask.id, "id"), ...(ask.name === undefined ? {} : { name: String(ask.name), password: String(ask.password ?? "") }) };
    case "input": {
      const input = fields(ask.input);
      oneOf(input.type, PAGE_INPUTS, "input");
      return { type: "input", input: input as unknown as PageInput };
    }
    case "drag": return { type: "drag", ...(ask.at === undefined ? {} : { at: readPoint(ask.at) }) };
    case "drop": return { type: "drop", at: readPoint(ask.at) };
    case "paste": return { type: "paste", ...(ask.text === undefined ? {} : { text: String(ask.text) }) };
    case "no-video": return { type: "no-video", view: finite(ask.view, "view") };
    default: throw new Error("\"type\" is not what a page is asked.");
  }
}
