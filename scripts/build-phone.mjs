// The phone app: the page by Vite, its push worker by esbuild, into dist/phone.
import { createHash } from "node:crypto";
import { cp, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build as bundle } from "esbuild";
import { build as buildPage } from "vite";
import { copyPhoneAssets } from "./phone-assets.mjs";

/** All the script the app needs to start, compressed as the site sends it. */
const MAX_START_SCRIPT_KB = 230;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(repoRoot, "src/mobile");
const target = path.join(repoRoot, "dist/phone");

const { output } = await buildPage({ configFile: path.join(repoRoot, "vite.mobile.config.mts"), logLevel: "warn" });
await copyPhoneAssets(target);
const copied = ["_headers", "manifest.webmanifest", "apple-touch-icon.png"];
for (const file of copied) await cp(path.join(source, file), path.join(target, file));
// Without this page the site answers a missing file with the app's own page.
await cp(path.join(source, "page/404.html"), path.join(target, "404.html"));
// Runs before the first picture, so it is no module and Vite leaves it alone.
await cp(path.join(source, "page/theme.js"), path.join(target, "theme.js"));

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

// What the worker keeps for a start without a connection.
const files = [...output.map((file) => file.fileName).filter((fileName) => fileName !== "index.html"), "theme.js", "manifest.webmanifest", "apple-touch-icon.png", "assets/accordagents-mark.png"];
// The cache is named by everything the build holds: avatars and logos come into
// it when they are shown, under addresses that stay the same.
const hash = createHash("sha256");
for (const entry of (await readdir(target, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  .map((entry) => path.relative(target, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort()) {
  hash.update(entry).update(await readFile(path.join(target, entry)));
}
await bundle({ entryPoints: [path.join(source, "worker/service-worker.js")],
  outfile: path.join(target, "service-worker.js"), bundle: true,
  // Readable: the release finds ASSET_VERSION in it.
  minify: false,
  format: "iife", platform: "browser", target: "es2022", charset: "utf8",
  define: { SHELL: JSON.stringify({ hash: hash.digest("hex").slice(0, 16), files: files.map((file) => `./${file}`) }) } });

console.log(`dist/phone: ${startScript.toFixed(1)} KB of script to start.`);
