import fs from "node:fs";
import path from "node:path";

const OLD_APP = new Set(["app", "styles"]);

/** The source folders of the phone app in TypeScript, for the lints. The app it replaces lies beside them and keeps its own rules. */
export function phoneSourceFolders(root) {
  const phoneRoot = path.join(root, "src", "mobile");
  return fs.readdirSync(phoneRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !OLD_APP.has(entry.name))
    .map((entry) => path.join(phoneRoot, entry.name));
}
