#!/bin/bash
# Step 0 / Antigravity, print mode (Gemini API key route) against the mock: does agy go on with a
# conversation written into its store by buildImportedConversation.py, and what does it send?
# Run after 02-print-native-session.sh (it reuses that throwaway HOME and its conversation as template).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
W=/tmp/provider-switch-step0/antigravity
HOME_DIR=$W/native-home
WS=$W/ws-import
PORT=8790
mkdir -p "$WS"
rm -f "$W/import-requests.jsonl"
sed "s#/tmp/provider-switch-probe#$WS#g" "$HERE/../fixture.json" > "$W/fixture-local.json"
CONV=$(PYTHONPATH="$HERE" "$W/venv/bin/python" "$HERE/buildImportedConversation.py" "$W/agy-descriptors-2023.pb" \
  "$W/native-before-compaction.db" "$W/fixture-local.json" "$HERE/../probe-image.png" "$HOME_DIR/.gemini/antigravity-cli/conversations")
echo "$CONV" > "$W/import-conversation-id.txt"
PORT=$PORT LOG=$W/import-requests.jsonl node "$HERE/mockGemini.mjs" > "$W/import-mock.out" 2>&1 &
MOCK=$!
trap 'kill $MOCK 2>/dev/null' EXIT
sleep 1
for turn in 1 2; do
  printf 'Continue after the switch. Marker M-USER-NEXT-%s' "$turn" | (cd "$WS" && HOME="$HOME_DIR" GEMINI_API_KEY=dummy-not-a-key \
    GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:$PORT timeout 120 agy --output-format json --conversation "$CONV" \
    --log-file "$W/import-turn$turn.log" --add-dir "$WS" --settings '{"modelProvider":"gemini"}') > "$W/import-turn$turn.out" 2> "$W/import-turn$turn.err"
  echo "[turn$turn] exit=$? $(cat "$W/import-turn$turn.out")"
done
echo "conversation $CONV"
