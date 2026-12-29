#!/usr/bin/env bash
# Step 0, Grok: every check that needs no model and no credentials of the User.
# Grok (`grok agent stdio`, driven as AccordAgents drives it) runs from a
# temporary GROK_HOME whose model points at a scripted local mock with a dummy
# key: what Grok stores and sends is real, only the model's replies are scripted.
# Prints the comparisons; KEEP=1 keeps the work folder (bodies of synthetic sessions only).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
FIXTURE="$HERE/../fixture.json"
WORK="${WORK:-/tmp/provider-switch-step0/grok-run}"
GROK="${GROK:-$HOME/.grok/bin/grok}"
PORT=18766
TOOL="$HERE/grok_session.py"
MOCK_PID=""

rm -rf "$WORK"
python3 -I "$HERE/scenarios.py" "$WORK" "$FIXTURE" "$GROK" "$PORT" 18765 >/dev/null

mock() { stop; node "$HERE/mock-responses.mjs" "$PORT" "$WORK/$1" "$WORK/runs/$2" >/dev/null & MOCK_PID=$!; sleep 1; }
stop() { if [ -n "$MOCK_PID" ]; then kill "$MOCK_PID" 2>/dev/null || true; wait "$MOCK_PID" 2>/dev/null || true; MOCK_PID=""; fi; }
trap stop EXIT
drive() { node "$HERE/acp-driver.mjs" "$WORK/runs/$1.json" "$WORK/runs/$1.transcript.jsonl" > "$WORK/runs/$1.out.json"; python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print(sys.argv[2], [ {k: v for k, v in s.items() if k in ("op","stopReason","error")} for s in d["steps"]])' "$WORK/runs/$1.out.json" "$1"; }
sid_of() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["sessionId"])' "$WORK/runs/$1.out.json"; }
set_sid() { python3 -I -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d["steps"][0]["sessionId"]=sys.argv[2]; json.dump(d,open(p,"w"))' "$WORK/runs/$1.json" "$2"; }
dir_of() { echo "$WORK/home/sessions/$(python3 -I -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$WORK/$1")/$2"; }
answered() { grep -l "\"answer\": \"$2\"" "$WORK/$1"/*.json | head -1; }
digest() { python3 -I -c 'import json,sys; d=json.load(sys.stdin); print(sys.argv[1], "equal=%s items=%s/%s sha=%s" % (d["equal"], d["historyItems"], d["requestItems"], d["requestSha256"][:16]), d.get("firstDifference", {}).get("index", ""))' "$1"; }
marks() { python3 -I -c 'import json,sys; d=json.load(sys.stdin); print(sys.argv[1], "markers exactly once=%s in order=%s images=%s reasoning items=%s" % (d["allExactlyOnce"], d["inFixtureOrder"], len(d["images"]), len(d["reasoningItems"])))' "$1"; }

echo "== 1. native session (tools in parallel, error, question, picture, /compact)"
mock mock-native replies-native.json
drive native
NATIVE="$(dir_of native "$(sid_of native)")"
python3 -I "$TOOL" compare "$NATIVE" "$(answered mock-native reply-5)" --history-drop-last 1 | digest "after compaction: chat_history vs next request"
mkdir -p "$WORK/precompact"
python3 -I -c 'import json,glob,sys; r=json.load(open(glob.glob(sys.argv[1]+"/compaction_requests/*.json")[0])); open(sys.argv[2]+"/chat_history.jsonl","w").write("".join(json.dumps(e)+"\n" for e in r["chat_history"]))' "$NATIVE" "$WORK/precompact"
python3 -I "$TOOL" compare "$WORK/precompact" "$(answered mock-native reply-4)" | digest "before compaction: saved history vs summarization request"
python3 -I "$TOOL" compare "$WORK/precompact" "$(answered mock-native reply-3)" --history-drop-last 2 | digest "picture turn: saved history vs its request"

echo "== 2. import by writing chat_history.jsonl, then resume + turn, resume again + turn"
python3 -I "$TOOL" import "$FIXTURE" "$WORK/home" "$WORK/imported" "$(cat "$WORK/runs/import-session-id.txt")" >/dev/null
IMPORTED="$(dir_of imported "$(cat "$WORK/runs/import-session-id.txt")")"
mock mock-import replies-import.json
drive import-a
python3 -I "$TOOL" markers "$FIXTURE" "$(answered mock-import reply-0)" | marks "turn 1 request"
python3 -I "$TOOL" compare "$IMPORTED" "$(answered mock-import reply-0)" --history-drop-last 1 | digest "turn 1: chat_history vs request"
python3 -I "$TOOL" export "$IMPORTED" > "$WORK/runs/export-1.json"
drive import-b
python3 -I "$TOOL" markers "$FIXTURE" "$(answered mock-import reply-1)" | marks "turn 2 request (new process)"
python3 -I "$TOOL" compare "$IMPORTED" "$(answered mock-import reply-1)" --history-drop-last 1 | digest "turn 2: chat_history vs request"
python3 -I "$TOOL" export "$IMPORTED" > "$WORK/runs/export-2.json"
python3 -I -c 'import json,sys; a=json.load(open(sys.argv[1])); b=json.load(open(sys.argv[2])); print("re-export: first export is a prefix of the second:", b[:len(a)]==a, len(a), len(b))' "$WORK/runs/export-1.json" "$WORK/runs/export-2.json"
drive load-imported
python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print("session/load replays to the client:", {k: v for k, v in d["notifications"].items() if k.startswith("session/update:") and "chunk" in k})' "$WORK/runs/load-imported.out.json"

echo "== 3. import appended to a session Grok made (session/new with the member's rules, no prompt)"
drive newonly
NEWID="$(sid_of newonly)"
python3 -I "$TOOL" append "$FIXTURE" "$(dir_of newonly "$NEWID")" >/dev/null
set_sid append-resume "$NEWID"
drive append-resume
python3 -I "$TOOL" markers "$FIXTURE" "$(answered mock-import reply-2)" | marks "turn request"
python3 -I "$TOOL" compare "$(dir_of newonly "$NEWID")" "$(answered mock-import reply-2)" --history-drop-last 1 | digest "chat_history vs request"
python3 -I -c 'import json,sys; b=json.load(open(sys.argv[1]))["requestBody"]["input"]; print("member rules in system item:", "R-RULE-1" in json.dumps(b[0]), "| <user_info> anywhere:", "<user_info>" in json.dumps(b))' "$(answered mock-import reply-2)"

echo "== 4. picture eviction under max_request_bytes"
mock mock-evict replies-evict.json
drive evict-1
EVID="$(sid_of evict-1)"
cp "$WORK/home/config.toml" "$WORK/runs/config.saved.toml"
python3 -I -c 'import sys; p=sys.argv[1]; s=open(p).read(); open(p,"w").write(s.replace("supports_backend_search = true\n","supports_backend_search = true\nmax_request_bytes = 190000\n",1))' "$WORK/home/config.toml"
set_sid evict-2 "$EVID"
drive evict-2
cp "$WORK/runs/config.saved.toml" "$WORK/home/config.toml"
python3 -I "$TOOL" compare "$(dir_of evict "$EVID")" "$(answered mock-evict reply-1)" --history-drop-last 1 | digest "chat_history vs request (expected unequal)"
python3 -I -c 'import json,sys; t=json.dumps(json.load(open(sys.argv[1]))["requestBody"]["input"]); print("request: input_image count", t.count("input_image"), "| placeholder:", "earlier image was removed" in t)' "$(answered mock-evict reply-1)"
python3 -I -c 'import json,sys; t=open(sys.argv[1]+"/chat_history.jsonl").read(); print("chat_history: image parts", t.count("\"type\": \"image\"") + t.count("\"type\":\"image\""))' "$(dir_of evict "$EVID")"

echo "== 5. a picture in a tool result: what Grok keeps, and what its model gets on the next turn"
mock mock-picture replies-picture.json
drive picture
python3 -I -c 'import json,sys; r=[json.loads(l) for l in open(sys.argv[1]+"/chat_history.jsonl")]; t=next(e for e in r if e["type"]=="tool_result"); print("chat_history: content", repr(t["content"]), "| images", [p["url"][:22] for p in t["images"]])' "$(dir_of picture "$(sid_of picture)")"
python3 -I -c 'import json,sys; o=next(i for i in json.load(open(sys.argv[1]))["requestBody"]["input"] if i.get("type")=="function_call_output"); print("request: output parts", [p["type"] for p in o["output"]])' "$(answered mock-picture reply-2)"

stop
if [ "${KEEP:-0}" != "1" ]; then rm -rf "$WORK"; echo "work folder removed"; fi
