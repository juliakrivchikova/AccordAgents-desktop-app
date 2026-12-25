// The phone app: the page by Vite, its push worker by esbuild, into dist/mobile.
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build as bundle } from "esbuild";
import { build as buildPage } from "vite";
import { PHONE_APP_SOURCES } from "./phone-app-stable-deploy.mjs";
import { copyPhoneAssets } from "./phone-assets.mjs";

/** All the script the app needs to start, compressed as the site sends it. */
const MAX_START_SCRIPT_KB = 230;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(repoRoot, "src/mobile");
const target = path.join(repoRoot, "dist/mobile");

const builtFrom = [];
const { output } = await buildPage({
  configFile: path.join(repoRoot, "vite.mobile.config.mts"), logLevel: "warn",
  plugins: [{ name: "built-from", generateBundle() { builtFrom.push(...[...this.getWatchFiles(), ...this.getModuleIds()].filter(path.isAbsolute)); } }]
});
await copyPhoneAssets(target);

const chunks = new Map(output.filter((file) => file.type === "chunk").map((file) => [file.fileName, file]));
const startsWith = (fileName, found = new Set()) => {
  if (!found.has(fileName)) {
    found.add(fileName);
    for (const imported of chunks.get(fileName).imports) startsWith(imported, found);
  }
  return found;
};
const entry = [...chunks.values()].find((chunk) => chunk.isEntry);
const startScript = [...startsWith(entry.fileName)].reduce((size, fileName) => size + gzipSync(chunks.get(fileName).code).length, 0) / 1024;
if (startScript > MAX_START_SCRIPT_KB) {
  throw new Error(`The phone app needs ${startScript.toFixed(1)} KB of script to start; the limit is ${MAX_START_SCRIPT_KB} KB. Load later what the first screen does not show.`);
}

// What the worker keeps for a start without a connection. Sorted, because Vite
// gives the pictures in any order and the same app must make the same worker.
const files = [...output.map((file) => file.fileName).filter((fileName) => fileName !== "index.html"), "theme.js", "manifest.webmanifest", "apple-touch-icon.png", "assets/accordagents-mark.png"].sort();
// The cache is named by everything the build holds: avatars and logos come into
// it when they are shown, under addresses that stay the same.
const hash = createHash("sha256");
for (const entry of (await readdir(target, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  .map((entry) => path.relative(target, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort()) {
  hash.update(entry).update(await readFile(path.join(target, entry)));
}
const { metafile } = await bundle({ entryPoints: [path.join(source, "service-worker.js")],
  outfile: path.join(target, "service-worker.js"), bundle: true, metafile: true, absWorkingDir: repoRoot,
  // Readable: the release finds ASSET_VERSION in it.
  minify: false,
  format: "iife", platform: "browser", target: "es2022", charset: "utf8",
  define: { SHELL: JSON.stringify({ hash: hash.digest("hex").slice(0, 16), files: files.map((file) => `./${file}`) }) } });

// A stable release looks at these sources to see that beta has a newer phone
// app. package.json is not among them: every release changes its version.
builtFrom.push(...Object.keys(metafile.inputs).filter((file) => !file.startsWith("<")).map((file) => path.join(repoRoot, file)));
const unseen = [...new Set(builtFrom.map((file) => path.relative(repoRoot, file.split("?")[0]).split(path.sep).join("/")))]
  .filter((file) => file !== "package.json" && !file.includes("node_modules/") && !PHONE_APP_SOURCES.some((listed) => file === listed || file.startsWith(`${listed}/`)));
if (unseen.length > 0) {
  throw new Error(`A stable release would not see a change in ${unseen.join(", ")}. Add it to PHONE_APP_SOURCES in scripts/phone-app-stable-deploy.mjs.`);
}

console.log(`dist/mobile: ${startScript.toFixed(1)} KB of script to start.`);
