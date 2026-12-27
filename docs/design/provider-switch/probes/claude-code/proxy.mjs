#!/usr/bin/env node
// Step-0 capture proxy for Claude Code: listens on 127.0.0.1:<port>, forwards
// every request to the upstream (default https://api.anthropic.com) with the
// client's own headers, and writes ONLY request and response bodies to
// <logDir>/<seq>-<kind>.req.json / .resp.txt. No header (and so no credential)
// is ever written. Usage: node proxy.mjs <port> <logDir> [upstream]
// upstream https://blackhole.invalid: record the body, forward nothing, answer 400.
import http from "node:http";
import https from "node:https";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";

const port = Number(process.argv[2] ?? 18431);
const logDir = process.argv[3] ?? "./capture";
const upstream = new URL(process.argv[4] ?? "https://api.anthropic.com");
mkdirSync(logDir, { recursive: true });

const HOP_BY_HOP = new Set(["host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "content-length", "accept-encoding"]);
let seq = 0;

function kindOf(urlPath) {
  if (urlPath.includes("count_tokens")) return "count_tokens";
  if (urlPath.startsWith("/v1/messages")) return "messages";
  return urlPath.replace(/[^a-z0-9]+/gi, "_").slice(0, 40) || "root";
}

http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const n = String(++seq).padStart(3, "0");
    const body = Buffer.concat(chunks);
    const kind = kindOf(req.url ?? "/");
    const base = path.join(logDir, `${n}-${kind}`);
    let parsed;
    try { parsed = body.length ? JSON.parse(body.toString("utf8")) : undefined; } catch { parsed = undefined; }
    writeFileSync(`${base}.req.json`, JSON.stringify({ method: req.method, path: req.url, at: new Date().toISOString(), body: parsed ?? (body.length ? body.toString("utf8") : null) }, null, 1));
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(key.toLowerCase())) headers[key] = value;
    }
    headers["accept-encoding"] = "identity";
    // PROBE_EXTRA_BETA: one more anthropic-beta value on /v1/messages (e.g.
    // thinking-binding-controls-2026-08-01, so the response lists in
    // `input_transformations` each thinking block that failed the API's check).
    if (process.env.PROBE_EXTRA_BETA && kind === "messages") {
      const current = headers["anthropic-beta"];
      headers["anthropic-beta"] = current ? `${current},${process.env.PROBE_EXTRA_BETA}` : process.env.PROBE_EXTRA_BETA;
    }
    headers["content-length"] = String(body.length);
    if (upstream.hostname === "blackhole.invalid") {
      // Record only: nothing reaches the API, the CLI gets a 400 it does not retry.
      const error = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "step-0 probe: request recorded, not forwarded" } });
      writeFileSync(`${base}.resp.txt`, `HTTP 400 (not forwarded)\n${error}\n`);
      res.writeHead(400, { "content-type": "application/json" });
      res.end(error);
      return;
    }
    const target = new URL(req.url ?? "/", upstream);
    const upstreamReq = https.request(target, { method: req.method, headers }, (upstreamRes) => {
      writeFileSync(`${base}.resp.txt`, `HTTP ${upstreamRes.statusCode}\n`);
      const outHeaders = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (!["connection", "transfer-encoding", "content-length"].includes(key.toLowerCase())) outHeaders[key] = value;
      }
      res.writeHead(upstreamRes.statusCode ?? 502, outHeaders);
      upstreamRes.on("data", (chunk) => {
        appendFileSync(`${base}.resp.txt`, chunk);
        res.write(chunk);
      });
      upstreamRes.on("end", () => res.end());
    });
    upstreamReq.on("error", (error) => {
      appendFileSync(`${base}.resp.txt`, `PROXY ERROR ${error.message}\n`);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    upstreamReq.end(body);
  });
}).listen(port, "127.0.0.1", () => {
  process.stdout.write(`capture proxy on http://127.0.0.1:${port} -> ${upstream.origin}, bodies to ${logDir}\n`);
});
