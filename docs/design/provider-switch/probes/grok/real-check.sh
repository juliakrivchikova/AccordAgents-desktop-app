#!/usr/bin/env bash
# Step 0, Grok: the same import + continuation on the REAL model, with the
# User's own grok.com login. Two short turns (effort low, ~25k input tokens
# each: Grok's system prompt, tools and skills list), billed to her plan.
#
# Run only when (1) the plan has usage left (the script checks x.ai/billing
# first and stops at 100 %), (2) no other Grok runs on this machine: while
# GROK_CLI_CHAT_PROXY_BASE_URL is set, Grok refetches its model list through the
# local proxy and caches that base URL in ~/.grok/models_cache.json, which every
# Grok on the machine reads. The exit trap refreshes it with a plain
# `grok models` and checks that no 127.0.0.1 URL is left.
#
# body-proxy.mjs forwards everything to cli-chat-proxy.grok.com and writes only
# bodies (never headers). The probe's own session is deleted with
# `grok sessions delete`; its prompt-history folder (only this probe's cwd) is removed.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
FIXTURE="$HERE/../fixture.json"
WORK="${WORK:-/tmp/provider-switch-step0/grok-real}"
GROK="${GROK:-$HOME/.grok/bin/grok}"
GROK_HOME_REAL="${GROK_HOME:-$HOME/.grok}"
PROXY_PORT=18765
TOOL="$HERE/grok_session.py"
PROXY_PID=""

rm -rf "$WORK"
python3 -I "$HERE/scenarios.py" "$WORK" "$FIXTURE" "$GROK" 18766 "$PROXY_PORT" >/dev/null
SID="$(cat "$WORK/runs/real-session-id.txt")"
CWD="$WORK/realimport"
GROUP="$GROK_HOME_REAL/sessions/$(python3 -I -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$CWD")"

cleanup() {
  if [ -n "$PROXY_PID" ]; then kill "$PROXY_PID" 2>/dev/null || true; wait "$PROXY_PID" 2>/dev/null || true; fi
  if [ -d "$GROUP/$SID" ]; then (cd "$CWD" && GROK_DISABLE_AUTOUPDATER=1 env -u GROK_CLI_CHAT_PROXY_BASE_URL "$GROK" sessions delete "$SID" || true); fi
  if [ -d "$GROUP" ] && [ -z "$(ls "$GROUP" | grep -v '^prompt_history.jsonl$' || true)" ]; then rm -r "$GROUP"; fi
  (cd /tmp && GROK_DISABLE_AUTOUPDATER=1 env -u GROK_CLI_CHAT_PROXY_BASE_URL "$GROK" models >/dev/null 2>&1 || true)
  if grep -q "127.0.0.1:$PROXY_PORT" "$GROK_HOME_REAL/models_cache.json"; then echo "WARNING: ~/.grok/models_cache.json still points at the probe proxy; run 'grok models'"; else echo "models cache: real endpoint"; fi
  if [ "${KEEP:-0}" != "1" ]; then rm -rf "$WORK"; fi
}
trap cleanup EXIT

drive() { node "$HERE/acp-driver.mjs" "$WORK/runs/$1.json" "$WORK/runs/$1.transcript.jsonl" > "$WORK/runs/$1.out.json"; python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print(sys.argv[2], [ {k: v for k, v in s.items() if k in ("op","stopReason","error")} for s in d["steps"]])' "$WORK/runs/$1.out.json" "$1"; }
main_request() { python3 -I -c '
import json,glob,sys
for path in sorted(glob.glob(sys.argv[1]+"/*.json")):
    entry = json.load(open(path)); body = entry.get("requestBody")
    if entry.get("path","").endswith("/responses") and isinstance(body, dict) and len(body.get("tools") or []) > 1 and sys.argv[2] in json.dumps(body.get("input")):
        print(path); break' "$WORK/proxy" "$1"; }
drop_for() { python3 -I -c 'import json,sys; print(1 if json.load(open(sys.argv[1]))["status"] == 200 else 0)' "$1"; }
status_of() { python3 -I -c 'import json,sys; e=json.load(open(sys.argv[1])); print("HTTP", e["status"], "|", (e["responseBody"] if e["status"] != 200 else "ok")[:200])' "$1"; }

echo "== plan usage"
drive billing
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1]))["steps"][0].get("result") or {}; c=r.get("config") or {}; p=c.get("creditUsagePercent"); print("creditUsagePercent", p, "period ends", (c.get("currentPeriod") or {}).get("end")); sys.exit(1 if p is not None and p >= 100 else 0)' "$WORK/runs/billing.out.json" || { if [ "${FORCE:-0}" = "1" ]; then echo "FORCE=1: going on (the turns end in HTTP 402; checks the script only)"; else echo "plan usage exhausted: stop"; exit 2; fi; }

node "$HERE/body-proxy.mjs" "$PROXY_PORT" "$WORK/proxy" >/dev/null & PROXY_PID=$!
sleep 1

echo "== import into the real store, resume + turn 1"
python3 -I "$TOOL" import "$FIXTURE" "$GROK_HOME_REAL" "$CWD" "$SID" >/dev/null
drive real-a
R1="$(main_request C-USER-1-Q1W2)"
status_of "$R1"
python3 -I "$TOOL" markers "$FIXTURE" "$R1" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print("turn 1 markers exactly once:", d["allExactlyOnce"], "in order:", d["inFixtureOrder"])'
python3 -I "$TOOL" compare "$GROUP/$SID" "$R1" --history-drop-last "$(drop_for "$R1")" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print("turn 1 chat_history vs request:", d["equal"], d["historyItems"], d["requestItems"])'
python3 -I "$TOOL" export "$GROUP/$SID" > "$WORK/runs/real-export-1.json"

echo "== resume again (new process) + turn 2"
drive real-b
R2="$(main_request C-USER-2-T6Y7)"
status_of "$R2"
python3 -I "$TOOL" markers "$FIXTURE" "$R2" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print("turn 2 markers exactly once:", d["allExactlyOnce"], "in order:", d["inFixtureOrder"])'
python3 -I "$TOOL" compare "$GROUP/$SID" "$R2" --history-drop-last "$(drop_for "$R2")" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print("turn 2 chat_history vs request:", d["equal"], d["historyItems"], d["requestItems"])'
python3 -I "$TOOL" export "$GROUP/$SID" > "$WORK/runs/real-export-2.json"
python3 -I -c 'import json,sys; a=json.load(open(sys.argv[1])); b=json.load(open(sys.argv[2])); print("re-export prefix:", b[:len(a)]==a, len(a), len(b))' "$WORK/runs/real-export-1.json" "$WORK/runs/real-export-2.json"
