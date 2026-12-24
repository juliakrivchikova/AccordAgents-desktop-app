import { cp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { copyPhoneAssets } from "./phone-assets.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const source = path.join(repoRoot, "src/mobile");
const target = path.join(repoRoot, "dist/mobile");

await rm(target, { recursive: true, force: true });
// The files of the folder itself. Its folders are sources: the app's own
// modules and styles go into one file each, the others are the new phone app
// (scripts/build-phone.mjs).
const appSource = path.join(source, "app");
const styleSource = path.join(source, "styles");
await cp(source, target, { recursive: true, filter: async (from) => from === source || (await stat(from)).isFile() });
// The phone app itself: one file on the phone, one module per subject here.
await build({ entryPoints: [path.join(appSource, "main.js")],
  outfile: path.join(target, "mobile-app.js"), bundle: true,
  format: "iife", platform: "browser", target: "es2022", charset: "utf8" });
// Its styles, in the order they override each other.
const styles = [
  "base", "chats", "chat-header", "messages", "artifact-notes", "member-chips", "accord", "finished-notes", "message-text", "composer",
  "waiting", "pairing", "stream-view", "artifact-view", "control-cards", "choice-cards", "chat-search", "refresh", "members-sheet",
  "new-chat", "new-chat-options", "send-log", "images", "folded-cards", "dock", "settings", "urgent-alerts",
  "sessions-view", "member-session", "provider-logos", "title-menu", "members-sheet-fork", "sessions-accord",
  "sessions-progress", "sessions-working", "cards-kept"
];
const styleTexts = await Promise.all(styles.map((name) => readFile(path.join(styleSource, `${name}.css`), "utf8")));
await writeFile(path.join(target, "mobile-app.css"), styleTexts.join("\n"));
// How the phone and its service worker talk to the User's server: signed
// requests, its own signed events, bodies by hash. The same bytes every other
// device signs, from the same module the tests check against the desktop's.
await build({ entryPoints: [path.join(repoRoot, "src/shared/hubDeviceClient.ts")],
  outfile: path.join(target, "mobile-hub-client.js"), bundle: true,
  format: "iife", globalName: "AccordHubClient", platform: "browser", target: "es2022" });
// The rules the phone must share with the desktop verbatim: which avatar a
// member shows, which messages are internal and stay off the timeline.
await build({ entryPoints: [path.join(repoRoot, "src/shared/mobileSharedRules.ts")],
  outfile: path.join(target, "mobile-shared.js"), bundle: true,
  format: "iife", globalName: "AccordMobileShared", platform: "browser", target: "es2022" });
await copyPhoneAssets(target);
// QR decoder for in-app pairing. Copied rather than bundled: it is a file of
// its own on the phone.
await cp(
  path.join(repoRoot, "node_modules/jsqr/dist/jsQR.js"),
  path.join(target, "jsqr.js")
);
