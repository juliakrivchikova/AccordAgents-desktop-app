#!/bin/bash
# Step 0 / Antigravity, print mode against the mock: does agy cut a long tool result before the model sees it,
# and what does it keep in its store? (A command printing ~640 KB.)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
W=/tmp/provider-switch-step0/antigravity
HOME_DIR=$W/native-home
WS=$W/ws-big
PORT=8792
mkdir -p "$WS"; rm -f "$W/big-requests.jsonl"
PORT=$PORT LOG=$W/big-requests.jsonl SCENARIO=$HERE/scenario-big-output.json node "$HERE/mockGemini.mjs" > /dev/null 2>&1 &
MOCK=$!; trap 'kill $MOCK 2>/dev/null' EXIT; sleep 1
printf 'Run the command. Marker M-USER-BIG-1-A1B2' | (cd "$WS" && HOME="$HOME_DIR" GEMINI_API_KEY=dummy-not-a-key GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:$PORT \
  timeout 180 agy --output-format json --dangerously-skip-permissions --add-dir "$WS" --settings '{"modelProvider":"gemini"}') > "$W/big.out" 2> "$W/big.err"
echo "exit=$? $(cat "$W/big.out")"
