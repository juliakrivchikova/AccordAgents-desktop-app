import fs from "node:fs";
import path from "node:path";

/**
 * The styles of the app in plain JS that src/mobile is rewritten from, in the
 * order they override each other (scripts/build-mobile-shell.mjs). They lie in
 * one folder with the new ones until it goes.
 */
export const oldPhoneStyles = [
  "base", "chats", "chat-header", "messages", "artifact-notes", "member-chips", "accord", "finished-notes", "message-text", "composer",
  "waiting", "pairing", "stream-view", "artifact-view", "control-cards", "choice-cards", "chat-search", "refresh", "members-sheet",
  "new-chat", "new-chat-options", "send-log", "images", "folded-cards", "dock", "settings", "urgent-alerts",
  "sessions-view", "member-session", "provider-logos", "title-menu", "members-sheet-fork", "sessions-accord",
  "sessions-progress", "sessions-working", "cards-kept"
];

const phoneRootOf = (root) => path.join(root, "src", "mobile");

/** The source folders of the phone app, for the lints. */
export function phoneSourceFolders(root) {
  const phoneRoot = phoneRootOf(root);
  return fs.readdirSync(phoneRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(phoneRoot, entry.name));
}

/** Whether a file belongs to the old app, which keeps its own rules: its modules are the `.js` under `app`. */
export function isOldPhoneFile(root, file) {
  const [folder, ...rest] = path.relative(phoneRootOf(root), file).split(path.sep);
  if (folder === "app") return file.endsWith(".js");
  return folder === "styles" && oldPhoneStyles.includes(path.basename(rest.join("/"), ".css"));
}
