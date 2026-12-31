import { clipboard, ClipboardItem, dialog, nativeImage, screen, type BrowserWindow } from "electron";
import { acceptedExtensions } from "../../../shared/chatAttachments";
import { t, type AppText } from "../../../shared/i18n";
import { CLIPBOARD_BYTES_MAX, type PageViewNews } from "../../../shared/pageView";

/** What a page of a machine opens outside its picture, and the clipboard:
 *  this computer's own, as for a page that is here. */

export interface PageClipboard {
  text?: string;
  html?: string;
  /** A PNG. */
  image?: Buffer;
}

const COPIED_FILES = /uri-list|file/;

/** How many of the screen's pixels one of the window's is. */
export function pixelsPerPoint(window: BrowserWindow | undefined): number {
  return window ? screen.getDisplayMatching(window.getBounds()).scaleFactor : 1;
}

/** The page's `alert` or `confirm`: whether the User accepted. `over`: the page went on without her. */
export async function askPageDialog(window: BrowserWindow | undefined, kind: "alert" | "confirm", message: string, over: AbortSignal): Promise<boolean> {
  const buttons = kind === "confirm" ? [t("OK"), t("Cancel")] : [t("OK")];
  const options = { type: "none" as const, message, buttons, defaultId: 0, cancelId: buttons.length - 1, signal: over };
  const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
  return response === 0;
}

type WantedFiles = Omit<Extract<PageViewNews, { type: "files" }>, "type" | "id">;

/** As Electron names them for a page that is here. */
const KIND_NAMES: Record<string, AppText> = { "image/*": "Image Files", "audio/*": "Audio Files", "video/*": "Video Files" };

/** The files or the folder she chose; none when she did not. */
export async function choosePageFiles(window: BrowserWindow | undefined, { multiple, folder, accept = "" }: WantedFiles): Promise<string[]> {
  const extensions = folder ? [] : acceptedExtensions(accept);
  const options = {
    properties: folder ? ["openDirectory" as const] : ["openFile" as const, ...(multiple ? ["multiSelections" as const] : [])],
    ...(extensions.length > 0 ? { filters: [{ name: t(KIND_NAMES[accept.trim()] ?? "Custom Files"), extensions }, { name: t("All Files"), extensions: ["*"] }] } : {})
  };
  const { filePaths } = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  return filePaths;
}

export async function writePageClipboard({ text, html, image }: PageClipboard): Promise<void> {
  const formats = {
    ...(text ? { "text/plain": text } : {}), ...(html ? { "text/html": html } : {}),
    ...(image?.length ? { "image/png": new Blob([new Uint8Array(image)], { type: "image/png" }) } : {})
  };
  if (Object.keys(formats).length > 0) await clipboard.write([new ClipboardItem(formats)]);
}

export async function readPageClipboard(): Promise<PageClipboard> {
  const items = await clipboard.read();
  const read = async (type: string): Promise<Blob | undefined> => {
    const payload = await items.find(({ types }) => types.includes(type))?.getType(type);
    return payload instanceof Blob ? payload : undefined;
  };
  const text = await (await read("text/plain"))?.text();
  const html = await (await read("text/html"))?.text();
  // The picture beside a copied file is its icon.
  const picture = items.some(({ types }) => types.some((type) => COPIED_FILES.test(type))) ? undefined : await read("image/png");
  const image = picture && fitting(Buffer.from(await picture.arrayBuffer()));
  return { ...(text ? { text: text.slice(0, CLIPBOARD_BYTES_MAX / 4) } : {}), ...(html && html.length <= CLIPBOARD_BYTES_MAX / 4 ? { html } : {}), ...(image ? { image } : {}) };
}

/** Smaller until it can go over. */
function fitting(png: Buffer): Buffer {
  let image = png;
  while (image.length > CLIPBOARD_BYTES_MAX / 2) {
    const large = nativeImage.createFromBuffer(image);
    image = large.resize({ width: Math.round(large.getSize().width * 0.7), quality: "best" }).toPNG();
  }
  return image;
}
