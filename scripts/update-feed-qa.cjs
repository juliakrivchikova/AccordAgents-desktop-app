// A stand-in for update.electronjs.org, for end-to-end QA of the desktop
// updater (docs/inspecting-the-desktop-app.md, "Testing the updater").
// usage: node scripts/update-feed-qa.cjs [port=18765] [logFile]
// GET /<owner>/<repo>/<platform>-<arch>/<version> -> 204, or JSON {name,notes,url,downloadMs,failDownload}
// GET /__control?repo=<owner/repo>&latest=<ver>  publish a release on a repo
// GET /__control?down=1|0                         the feed answers 503 while down
// GET /__control?downloadMs=N                     how long the fake download takes
// GET /__control?failDownload=1|0                 the download fails
// GET /__state                                     current state
const http = require("node:http");
const fs = require("node:fs");
const port = Number(process.argv[2] || 18765);
const logFile = process.argv[3] || require("node:path").join(require("node:os").tmpdir(), "accordagents-update-feed-qa.log");
const state = {
  latest: {
    "juliakrivchikova/AccordAgents-Releases": "1.11.14",
    "juliakrivchikova/AccordAgents-Beta-Releases": "1.11.15-beta.3"
  },
  down: false,
  downloadMs: 3000,
  failDownload: false
};
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v);
  if (!m) return undefined;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}
function cmp(l, r) {
  const a = parse(l), b = parse(r);
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : (a.pre.length === 0 ? 1 : -1);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined) return -1; if (y === undefined) return 1; if (x === y) continue;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
function log(line) { fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`); }
http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (url.pathname === "/__control") {
    if (url.searchParams.has("repo")) state.latest[url.searchParams.get("repo")] = url.searchParams.get("latest");
    if (url.searchParams.has("down")) state.down = url.searchParams.get("down") === "1";
    if (url.searchParams.has("downloadMs")) state.downloadMs = Number(url.searchParams.get("downloadMs"));
    if (url.searchParams.has("failDownload")) state.failDownload = url.searchParams.get("failDownload") === "1";
    log(`CONTROL ${url.search}`);
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(state)); return;
  }
  if (url.pathname === "/__state") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(state)); return; }
  const m = /^\/([^/]+\/[^/]+)\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (!m) { log(`404 ${url.pathname}`); res.writeHead(404); res.end(); return; }
  const [, repo, , version] = m;
  if (state.down) { log(`DOWN ${url.pathname}`); res.writeHead(503); res.end("down"); return; }
  const latest = state.latest[repo];
  if (!latest || !parse(version) || cmp(latest, version) <= 0) { log(`204 ${url.pathname} (latest ${latest})`); res.writeHead(204); res.end(); return; }
  const body = {
    name: `v${latest}`,
    notes: `Notes for ${latest}`,
    url: `https://github.com/${repo}/releases/download/v${latest}/AccordAgents-${latest}-mac.zip`,
    downloadMs: state.downloadMs,
    failDownload: state.failDownload
  };
  log(`200 ${url.pathname} -> ${latest}`);
  res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body));
}).listen(port, "127.0.0.1", () => log(`LISTEN ${port}`));
