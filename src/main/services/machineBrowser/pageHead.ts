import type { ChromePage } from "./chromePages";

/** The world of the page this looks from: nothing of it is seen by the page. */
const WORLD = "accordagents-tab";
const ICON_SIZE = 32;
const ICON_DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024;
/** One that is not drawn anew (SVG) is told as it is, up to this. */
const ICON_AS_IT_IS_MAX_CHARS = 32 * 1024;
const READ_BYTES = 256 * 1024;

export interface PageHead {
  title?: string;
  /** A data URL. */
  favicon?: string;
}

/** Answers with the title and the icon's address once either is another than
 *  what was told last. */
const NEXT_HEAD = `(told) => {
  const read = () => {
    const icon = document.querySelector('link[rel~="icon" i]')?.href || (/^https?:$/.test(location.protocol) && document.readyState !== "loading" ? new URL("/favicon.ico", location.href).href : "");
    return { title: document.title, icon };
  };
  return new Promise((resolve) => {
    const look = () => {
      const now = read();
      if (now.title === told.title && now.icon === told.icon) return false;
      observer.disconnect();
      document.removeEventListener("readystatechange", look);
      resolve(now);
      return true;
    };
    const observer = new MutationObserver(look);
    if (look()) return;
    observer.observe(document.head ?? document, { subtree: true, childList: true, characterData: true, attributeFilter: ["href", "rel"] });
    document.addEventListener("readystatechange", look);
  });
}`;

/** An icon of any kind a page may draw, as a small PNG. */
const DRAW_ICON = `async (base64, type) => {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type }), { resizeWidth: ${ICON_SIZE}, resizeHeight: ${ICON_SIZE}, resizeQuality: "high" });
  const canvas = new OffscreenCanvas(${ICON_SIZE}, ${ICON_SIZE});
  canvas.getContext("2d").drawImage(image, 0, 0);
  const drawn = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  return "data:image/png;base64," + btoa(String.fromCharCode(...drawn));
}`;

/** Its own bytes of an address only the page has. */
const READ_BLOB = `async (url) => {
  const blob = await (await fetch(url)).blob();
  return { type: blob.type, base64: await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.readAsDataURL(blob);
  }) };
}`;

type Run = <T>(script: string, ...args: unknown[]) => Promise<T>;

async function ownWorld(page: ChromePage): Promise<Run> {
  const { executionContextId } = await page.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: page.id, worldName: WORLD });
  return async <T>(script: string, ...args: unknown[]): Promise<T> => {
    const { result, exceptionDetails } = await page.send("Runtime.evaluate", {
      expression: `(${script})(${args.map((arg) => JSON.stringify(arg)).join(",")})`, contextId: executionContextId, returnByValue: true, awaitPromise: true
    }, 0);
    if (exceptionDetails) throw new Error("The page could not be read.");
    return result.value as T;
  };
}

/** Tells the page's title and icon now and whenever it changes them, until it is another page. */
export async function pageHead(page: ChromePage, isThere: () => boolean, tell: (head: PageHead) => void): Promise<void> {
  const run = await ownWorld(page);
  let told: { title: string; icon: string } = { title: "", icon: "" };
  while (isThere()) {
    const now = await run<{ title: string; icon: string }>(NEXT_HEAD, told);
    if (now.title !== told.title) tell({ title: now.title });
    if (now.icon !== told.icon && now.icon) {
      void readIcon(page, now.icon, (base64, type) => run<string>(DRAW_ICON, base64, type)).then((favicon) => { if (favicon) tell({ favicon }); }).catch(() => undefined);
    }
    told = now;
  }
}

/** Read as the page itself would, with its sign-in. */
async function readIcon(page: ChromePage, url: string, draw: (base64: string, type: string) => Promise<string>): Promise<string | undefined> {
  const { bytes, type } = await readResource(page, url, ICON_DOWNLOAD_MAX_BYTES);
  if (!type.startsWith("image/") || bytes.length === 0) return undefined;
  const base64 = bytes.toString("base64");
  return draw(base64, type).catch(() => base64.length <= ICON_AS_IT_IS_MAX_CHARS ? `data:${type};base64,${base64}` : undefined);
}

function dataUrl(url: string): { bytes: Buffer; type: string } {
  const [, type = "", base64, data = ""] = /^data:([^;,]*)(?:;[^;,]+)*?(;base64)?,(.*)$/s.exec(url) ?? [];
  return { type, bytes: base64 ? Buffer.from(data, "base64") : Buffer.from(decodeURIComponent(data)) };
}

/** What is at an address, asked for as the page itself would; nothing of what is larger. */
export async function readResource(page: ChromePage, url: string, maxBytes: number): Promise<{ bytes: Buffer; type: string }> {
  if (url.startsWith("data:")) return dataUrl(url);
  if (url.startsWith("blob:")) {
    const { type, base64 } = await (await ownWorld(page))<{ type: string; base64: string }>(READ_BLOB, url);
    return { type, bytes: Buffer.from(base64, "base64") };
  }
  const none = { bytes: Buffer.alloc(0), type: "" };
  const { resource } = await page.send("Network.loadNetworkResource", { frameId: page.id, url, options: { disableCache: false, includeCredentials: true } });
  if (!resource.success || !resource.stream) return none;
  const type = Object.entries(resource.headers ?? {}).find(([name]) => name.toLowerCase() === "content-type")?.[1];
  const chunks: Buffer[] = [];
  try {
    for (let size = 0, eof = false; !eof;) {
      const read = await page.send<{ data: string; eof: boolean; base64Encoded?: boolean }>("IO.read", { handle: resource.stream, size: READ_BYTES });
      const chunk = Buffer.from(read.data, read.base64Encoded ? "base64" : "utf8");
      chunks.push(chunk);
      size += chunk.length;
      eof = read.eof;
      if (size > maxBytes) return none;
    }
  } finally {
    void page.send("IO.close", { handle: resource.stream }).catch(() => undefined);
  }
  return { bytes: Buffer.concat(chunks), type: String(type ?? "").split(";")[0]!.trim() };
}
