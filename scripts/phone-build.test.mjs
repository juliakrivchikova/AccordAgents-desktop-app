/** What ships to the phone, read from the build (npm run build:main && npm run build:mobile): no browser. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { transform } from "esbuild";
import { PNG } from "pngjs";
import { appRoot } from "./phone-suite.mjs";
import { assetVersion } from "./phone-app-stable-deploy.mjs";

const require = createRequire(import.meta.url);
const { loadMobileOriginHeaders, mobileOriginHeadersForPath } = require("./mobile-origin-headers.cjs");
/** Where an installed phone looks for the next version of the app: the name cannot change. */
const WORKER = "service-worker.js";
const shipped = (file, encoding) => readFile(path.join(appRoot, file), encoding);

/** What the shipped worker asks the phone to keep as it installs. */
async function keptOffline() {
  const kept = [];
  const listeners = {};
  const cache = { addAll: async (files) => { kept.push(...files); }, add: async (file) => { kept.push(file); }, put: async () => undefined };
  const world = vm.createContext({
    URL, TextEncoder, TextDecoder, crypto, console, setTimeout, clearTimeout, indexedDB: {}, fetch: async () => new Response(""),
    caches: { open: async () => cache, keys: async () => [] },
    addEventListener: (type, listener) => { listeners[type] = listener; }, skipWaiting: () => undefined,
    location: new URL(`https://phone.test/${WORKER}`), registration: {}, clients: {}
  });
  world.self = world;
  world.importScripts = (...files) => files.forEach((file) => vm.runInContext(require("node:fs").readFileSync(path.join(appRoot, file.split("?")[0]), "utf8"), world));
  vm.runInContext(await shipped(WORKER, "utf8"), world);
  const waits = [];
  listeners.install({ waitUntil: (work) => waits.push(work) });
  await Promise.all(waits);
  return kept.map((file) => file.replace(/^\.\//, ""));
}

test("BUILD-1: the phone gets an app for its Home Screen: its manifest, its icon and every avatar a member can have", async () => {
  const page = await shipped("index.html", "utf8");
  const linked = (rel) => shipped(new RegExp(`<link rel="${rel}" href="([^"]+)"`).exec(page)[1]);
  const manifest = JSON.parse(await linked("manifest"));
  assert.deepEqual([manifest.name, manifest.display, manifest.start_url], ["AccordAgents", "standalone", "."]);
  assert.deepEqual([manifest.background_color, manifest.theme_color], ["#eceef2", "#eceef2"], "opened over the app's own background, not over a flash of another");
  // Android wants 192 at least for the Home Screen, and 512 for the start of the app.
  assert.deepEqual(manifest.icons.map(({ src, sizes, type }) => [src, sizes, type]), [["assets/accordagents-mark.png", "512x512", "image/png"]]);
  const mark = PNG.sync.read(await shipped(manifest.icons[0].src));
  assert.deepEqual([mark.width, mark.height], [512, 512]);

  // iOS takes its own icon from the page, not from the manifest.
  const icon = PNG.sync.read(await linked("apple-touch-icon"));
  const alpha = (x, y) => icon.data[(y * icon.width + x) * 4 + 3];
  assert.deepEqual([icon.width, icon.height, alpha(0, 90), alpha(90, 90)], [180, 180, 0, 255], "the mark alone, on nothing");

  const { CHAT_AVATAR_CATALOG, chatAvatarAssetFileName } = require("../dist/main/shared/chatAvatarCatalog.js");
  for (const avatar of CHAT_AVATAR_CATALOG) assert.ok((await shipped(`assets/avatars/${chatAvatarAssetFileName(avatar)}`)).length > 0, avatar.id);
});

test("BUILD-2: every script and style the page loads is shipped, can be read, and is kept for a start without a signal", async () => {
  const page = await shipped("index.html", "utf8");
  const loads = [...page.matchAll(/<(?:script|link)\b[^>]*>/g)].map(([tag]) => tag)
    .filter((tag) => tag.startsWith("<script") || /rel="(?:stylesheet|modulepreload)"/.test(tag))
    .map((tag) => /(?:src|href)="([^"]+)"/.exec(tag)[1].replace(/^\.?\//, ""));
  assert.ok(loads.some((file) => file.includes(".js")) && loads.some((file) => file.includes(".css")), `the page loads scripts and a style: ${loads}`);
  for (const file of loads) {
    const name = file.split("?")[0];
    const { warnings } = await transform(await shipped(name, "utf8"), { loader: path.extname(name).slice(1), logLevel: "silent" });
    if (name.endsWith(".css")) assert.deepEqual(warnings.filter(({ id }) => id === "css-syntax-error"), [], name);
  }

  const kept = await keptOffline();
  for (const file of loads) assert.ok(kept.includes(file), `an installed phone keeps ${file}`);
  for (const file of kept) assert.ok((await shipped(file.split("?")[0] || "index.html")).length > 0, `${file} is kept, so it is shipped`);
  const version = assetVersion(await shipped(WORKER, "utf8"));
  assert.ok(version, "a stable release reads from it which version the phone runs");
  for (const named of [...loads, ...kept].map((file) => file.split("?v=")[1]).filter(Boolean)) assert.equal(named, version, "all of one version");
});

test("BUILD-3: the phone's address guards the key it holds, always gives the newest app, and the page cannot be zoomed or dragged", async () => {
  const origin = loadMobileOriginHeaders(appRoot);
  const headers = (file) => mobileOriginHeadersForPath(origin, `/${file}`);
  assert.equal(headers(WORKER)["Cache-Control"], "public, max-age=0, must-revalidate", "a phone asks for the next version every time");
  for (const file of ["", "index.html", WORKER, "assets/any.png", "no-such-page"]) {
    const { "Content-Security-Policy": policy, ...rest } = headers(file);
    const allowed = Object.fromEntries(policy.split(";").map((rule) => rule.trim().split(/\s+/)).filter(([name]) => name).map(([name, ...sources]) => [name, sources.join(" ")]));
    assert.deepEqual(allowed, {
      "default-src": "'self'", "script-src": "'self'", "style-src": "'self'", "img-src": "'self' data:", "worker-src": "'self'", "manifest-src": "'self'",
      // The User's own server, wherever it is; no WebSocket.
      "connect-src": "'self' https:",
      "object-src": "'none'", "base-uri": "'none'", "frame-ancestors": "'none'", "form-action": "'none'"
    }, `/${file}`);
    assert.equal(rest["X-Content-Type-Options"], "nosniff");
    assert.equal(rest["Referrer-Policy"], "no-referrer");
    assert.match(rest["Permissions-Policy"], /camera=\(self\)/);
  }
  const viewport = /<meta name="viewport" content="([^"]+)"/.exec(await shipped("index.html", "utf8"))[1].split(/,\s*/);
  for (const rule of ["maximum-scale=1", "user-scalable=no", "viewport-fit=cover"]) assert.ok(viewport.includes(rule), rule);
});
