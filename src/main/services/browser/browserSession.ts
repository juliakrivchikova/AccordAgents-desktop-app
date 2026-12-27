import path from "node:path";
import { app, nativeImage, session, type Session } from "electron";
import { MAIN_DIRECTORY } from "../../mainDirectory";

const KEPT_PARTITION = "persist:browser";
const TEMPORARY_PARTITION = "browser-temporary";
/** What a page may do without asking; everything else (camera, location,
 *  notifications, devices) is refused, as in Claude's browser pane. */
const ALLOWED_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock"]);
const FAVICON_SIZE = 32;
/** The largest icon kept as it is; a larger picture is drawn small. */
const FAVICON_MAX_BYTES = 256 * 1024;
const FAVICON_DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024;
const FAVICON_TIMEOUT_MS = 10_000;

const prepared = new WeakSet<Session>();

/** Chrome's own user agent: sites (Google's sign-in among them) turn away
 *  one that names Electron or an app inside it. */
function plainUserAgent(userAgent: string): string {
  const own = new Set([app.getName().replace(/\s/g, ""), "Electron"]);
  return userAgent.split(" ").filter((part) => !own.has(part.split("/")[0] ?? "")).join(" ");
}

/** The browser's own storage, apart from the app's: kept between starts, or
 *  gone with the app when the User keeps no cookies. */
export function browserSession(keepCookies: boolean): Session {
  const own = session.fromPartition(keepCookies ? KEPT_PARTITION : TEMPORARY_PARTITION);
  if (!prepared.has(own)) {
    prepared.add(own);
    own.registerPreloadScript({ type: "frame", filePath: path.join(MAIN_DIRECTORY, "../preload/browserPage.js") });
    own.setUserAgent(plainUserAgent(own.getUserAgent()));
    own.setPermissionRequestHandler((_contents, permission, answer) => answer(ALLOWED_PERMISSIONS.has(permission)));
    own.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
  }
  return own;
}

export async function clearBrowsingData(own: Session): Promise<void> {
  await own.closeAllConnections();
  await Promise.all([own.clearStorageData(), own.clearCache(), own.clearAuthCache()]);
}

/** The answer's body, or nothing once it is larger than `max`. */
async function bodyUpTo(response: Response, max: number): Promise<Buffer | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > max) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** A page's icon as a data URL, asked for from the browser's own storage so
 *  the app's window never calls the site. */
export async function readFavicon(own: Session, url: string, signal: AbortSignal): Promise<string | undefined> {
  if (url.startsWith("data:image/")) return url.length <= FAVICON_MAX_BYTES ? url : undefined;
  if (!/^https?:/.test(url)) return undefined;
  const response = await own.fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(FAVICON_TIMEOUT_MS)]) });
  const type = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  if (!response.ok || !type.startsWith("image/")) {
    await response.body?.cancel();
    return undefined;
  }
  const bytes = await bodyUpTo(response, FAVICON_DOWNLOAD_MAX_BYTES);
  if (!bytes) return undefined;
  if (type === "image/png" || type === "image/jpeg") {
    const image = nativeImage.createFromBuffer(bytes);
    if (!image.isEmpty()) return image.resize({ width: FAVICON_SIZE, height: FAVICON_SIZE, quality: "best" }).toDataURL();
  }
  return bytes.length <= FAVICON_MAX_BYTES ? `data:${type};base64,${bytes.toString("base64")}` : undefined;
}
