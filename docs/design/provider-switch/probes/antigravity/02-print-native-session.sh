#!/bin/bash
# Step 0 / Antigravity, print mode on the Gemini API key route, as AccordAgents launches it
# (geminiExec.ts: prompt on stdin, --output-format json, --conversation <id> to resume,
# --settings {"modelProvider":"gemini"}, GEMINI_API_KEY + GOOGLE_GEMINI_BASE_URL).
# The endpoint is the local mock (mockGemini.mjs) and the key a dummy: no real key, no model call.
# HOME is a temp folder, so agy's store (conversations/, brain/, summaries) is a throwaway copy.
#
# Produces a native session with: APP block + user text, reasoning (thought part), assistant text,
# two parallel read_file calls (one fails: missing file), ask_question, an image read by read_file,
# then a third turn that replays the history, then an automatic compaction (AGY_CLI_AUTO_COMPACT_OVERRIDE)
# and one more turn after it. Every request body agy sends is in $W/native-requests.jsonl.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
W=/tmp/provider-switch-step0/antigravity
HOME_DIR=$W/native-home
WS=$W/ws-native
PORT=8788
COMPACT_OVERRIDE=${COMPACT_OVERRIDE:-20000}
USAGE_SCALE=${USAGE_SCALE:-3}
rm -rf "$HOME_DIR" "$WS" "$W/native-requests.jsonl" "$W"/native-before-compaction.db* "$W/native-brain-before-compaction"
mkdir -p "$HOME_DIR" "$WS"
printf 'alpha contents line one. Marker M-RESULT-1-C6L4\n' > "$WS/alpha-M-ARG-1-T5N6.txt"
cp "$HERE/../probe-image.png" "$WS/probe-image.png"

sed "s#__WS__#$WS#g" "$HERE/scenario-native.json" > "$W/scenario-native.json"
USAGE_SCALE=$USAGE_SCALE PORT=$PORT LOG=$W/native-requests.jsonl SCENARIO=$W/scenario-native.json node "$HERE/mockGemini.mjs" > "$W/native-mock.out" 2>&1 &
MOCK=$!
trap 'kill $MOCK 2>/dev/null' EXIT
sleep 1

run() { # $1 = label, rest = extra args; prompt on stdin
  local label=$1; shift
  (cd "$WS" && HOME="$HOME_DIR" GEMINI_API_KEY=dummy-not-a-key GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:$PORT \
    timeout 120 agy --output-format json --log-file "$W/native-$label.log" --add-dir "$WS" \
    --settings '{"modelProvider":"gemini"}' "$@") > "$W/native-$label.out" 2> "$W/native-$label.err"
  echo "[$label] exit=$? $(tail -c 600 "$W/native-$label.out")"
}

printf '<<<APP 1a2b3c4d>>>\nApp note seen by the member. Marker M-APP-1-Q7X2\n<<<END APP 1a2b3c4d>>>\nPlease look at two files and tell me what is in them. Marker M-USER-1-K9F3' | run turn1
CONV=$(python3 -I -c "import json,sys; print(json.load(open('$W/native-turn1.out'))['conversation_id'])")
echo "$CONV" > "$W/native-conversation-id.txt"
printf 'Here is a picture too: read %s/probe-image.png. Marker M-USER-2-D4S3' "$WS" | run turn2 --conversation "$CONV"
printf 'Anything else? Marker M-USER-3-R2T7' | run turn3 --conversation "$CONV"
for f in "$HOME_DIR/.gemini/antigravity-cli/conversations/$CONV".db*; do cp "$f" "$W/native-before-compaction.db${f##*.db}"; done
cp -R "$HOME_DIR/.gemini/antigravity-cli/brain/$CONV" "$W/native-brain-before-compaction"
printf 'One more question after compaction. Marker M-USER-4-C5K1' | AGY_CLI_AUTO_COMPACT_OVERRIDE=$COMPACT_OVERRIDE run turn4 --conversation "$CONV"
printf 'And the last one. Marker M-USER-5-L8P3' | run turn5 --conversation "$CONV"
echo "conversation $CONV"
