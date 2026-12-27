#!/usr/bin/env python3
"""Grok session tools for step 0 of the provider switch (grok 1.0.112).

  export    <session_dir>                      neutral items of chat_history.jsonl (JSON to stdout)
  request   <logged_request.json>              neutral items of a logged Responses request's `input`
  compare   <session_dir> <logged_request.json> [--history-drop-last N] [--input-drop-last N]
                                               chat_history.jsonl vs the request Grok sent: equal or the first difference
  markers   <fixture.json> <logged_request.json>
                                               every M-... marker of the fixture: count and order in the request, with the item it is in
  import    <fixture.json> <grok_home> <cwd> <session_id> [--reasoning summary|omit]
                                               writes a Grok session made from the fixture into <grok_home>/sessions
  append    <fixture.json> <session_dir> [--reasoning summary|omit]
                                               appends the fixture to a session Grok made with session/new (no prompt yet)
  structure <grok_home>                        record types and counters of every stored session (no content)

Nothing here reads credentials. `structure` prints only types, enum-like values and counts.
"""
import base64
import hashlib
import json
import os
import re
import sys
import urllib.parse
from collections import Counter
from datetime import datetime, timezone


def sha(data):
    return hashlib.sha256(data).hexdigest()


def image_part(url):
    match = re.match(r"data:([^;]+);base64,(.*)$", url or "", re.S)
    if not match:
        return {"type": "image", "url": url}
    return {"type": "image", "mimeType": match.group(1), "sha256": sha(base64.b64decode(match.group(2)))}


def history_items(session_dir):
    """chat_history.jsonl -> neutral items, in the order Grok keeps them."""
    items = []
    with open(os.path.join(session_dir, "chat_history.jsonl")) as handle:
        for line in handle:
            entry = json.loads(line)
            kind = entry["type"]
            if kind == "system":
                items.append({"type": "message", "role": "system", "parts": [{"type": "text", "text": entry["content"]}]})
            elif kind == "user":
                parts = []
                for part in entry["content"]:
                    if part["type"] == "text":
                        parts.append({"type": "text", "text": part["text"]})
                    elif part["type"] == "image":
                        parts.append(image_part(part.get("url")))
                    else:
                        parts.append({"type": part["type"]})
                item = {"type": "message", "role": "user", "parts": parts}
                if entry.get("synthetic_reason"):
                    item["synthetic"] = entry["synthetic_reason"]
                items.append(item)
            elif kind == "reasoning":
                items.append({
                    "type": "reasoning",
                    "id": entry.get("id"),
                    "summary": [part.get("text") for part in entry.get("summary") or []],
                    "encrypted": entry.get("encrypted_content"),
                })
            elif kind == "assistant":
                if entry.get("content"):
                    items.append({"type": "message", "role": "assistant", "parts": [{"type": "text", "text": entry["content"]}]})
                for call in entry.get("tool_calls") or []:
                    items.append({"type": "tool_call", "id": call["id"], "name": call["name"], "arguments": json.loads(call["arguments"] or "{}")})
            elif kind == "tool_result":
                items.append({"type": "tool_result", "callId": entry["tool_call_id"], "content": [{"type": "text", "text": entry["content"]}]})
            else:
                items.append({"type": "unknown", "grokType": kind})
    return items


def input_items(request_body):
    """The `input` of a Responses request -> the same neutral items."""
    items = []
    for entry in request_body["input"]:
        kind = entry.get("type")
        if kind == "message":
            content = entry["content"]
            parts = []
            if isinstance(content, str):
                parts.append({"type": "text", "text": content})
            else:
                for part in content:
                    if part["type"] in ("input_text", "output_text", "text"):
                        parts.append({"type": "text", "text": part["text"]})
                    elif part["type"] == "input_image":
                        parts.append(image_part(part.get("image_url")))
                    else:
                        parts.append({"type": part["type"]})
            items.append({"type": "message", "role": entry["role"], "parts": parts})
        elif kind == "reasoning":
            items.append({
                "type": "reasoning",
                "id": entry.get("id"),
                "summary": [part.get("text") for part in entry.get("summary") or []],
                "encrypted": entry.get("encrypted_content"),
            })
        elif kind == "function_call":
            items.append({"type": "tool_call", "id": entry["call_id"], "name": entry["name"], "arguments": json.loads(entry["arguments"] or "{}")})
        elif kind == "function_call_output":
            output = entry["output"]
            text = output if isinstance(output, str) else json.dumps(output)
            items.append({"type": "tool_result", "callId": entry["call_id"], "content": [{"type": "text", "text": text}]})
        else:
            items.append({"type": "unknown", "wireType": kind})
    return items


def without_marks(items):
    return [{key: value for key, value in item.items() if key != "synthetic"} for item in items]


def digest(items):
    return sha(json.dumps(items, sort_keys=True, ensure_ascii=False).encode())


def compare(session_dir, request_path, history_drop_last=0, input_drop_last=0):
    history = without_marks(history_items(session_dir))
    sent = input_items(json.load(open(request_path))["requestBody"])
    if history_drop_last:
        history = history[:-history_drop_last]
    if input_drop_last:
        sent = sent[:-input_drop_last]
    result = {"historyItems": len(history), "requestItems": len(sent), "historySha256": digest(history), "requestSha256": digest(sent)}
    result["equal"] = history == sent
    if not result["equal"]:
        for index, (left, right) in enumerate(zip(history, sent)):
            if left != right:
                result["firstDifference"] = {"index": index, "history": brief(left), "request": brief(right)}
                break
        else:
            result["firstDifference"] = {"index": min(len(history), len(sent)), "note": "one is a prefix of the other"}
    return result


def brief(item):
    text = json.dumps(item, ensure_ascii=False)
    return text if len(text) < 300 else text[:300] + "..."


def fixture_markers(fixture):
    found = []
    for match in re.finditer(r"M-[A-Z]+-\d-[A-Z0-9]{4}", json.dumps(fixture)):
        if match.group(0) not in found:
            found.append(match.group(0))
    return found


def markers(fixture_path, request_path):
    fixture = json.load(open(fixture_path))
    sent = input_items(json.load(open(request_path))["requestBody"])
    rows = []
    for marker in fixture_markers(fixture):
        where = [index for index, item in enumerate(sent) if marker in json.dumps(item)]
        count = sum(json.dumps(item).count(marker) for item in sent)
        first = sent[where[0]] if where else None
        rows.append({
            "marker": marker,
            "count": count,
            "itemIndex": where[0] if where else None,
            "item": (first["type"] + ":" + first.get("role", first.get("name", first.get("callId", "")))) if first else None,
        })
    positions = [row["itemIndex"] for row in rows if row["itemIndex"] is not None]
    images = [part for item in sent if item["type"] == "message" for part in item["parts"] if part["type"] == "image"]
    return {
        "markers": rows,
        "allExactlyOnce": all(row["count"] == 1 for row in rows),
        "inFixtureOrder": positions == sorted(positions),
        "images": images,
        "reasoningItems": [item for item in sent if item["type"] == "reasoning"],
    }


def encode_cwd(cwd):
    return urllib.parse.quote(cwd, safe="")


def now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def fixture_entries(fixture_path, reasoning="summary"):
    """Fixture -> Grok chat_history entries. Roles and links map one to one:
    user/assistant messages, an assistant's tool calls on its entry, each
    result as tool_result with its call id, a picture as an inline data URL.
    `isError` has no field in Grok's format (its own failed tools are text)."""
    fixture = json.load(open(fixture_path))
    base = os.path.dirname(os.path.abspath(fixture_path))
    entries = []
    prompt_index = 0
    for item in fixture["items"]:
        kind = item["type"]
        if kind == "message" and item["role"] == "user":
            content = []
            for part in item["parts"]:
                if part["type"] == "text":
                    content.append({"type": "text", "text": part["text"]})
                elif part["type"] == "image":
                    data = open(os.path.join(base, part["path"]), "rb").read()
                    assert sha(data) == part["sha256"]
                    content.append({"type": "image", "url": f"data:{part['mimeType']};base64,{base64.b64encode(data).decode()}"})
            entries.append({"type": "user", "content": content, "prompt_index": prompt_index})
            prompt_index += 1
        elif kind == "reasoning":
            if reasoning == "omit":
                continue
            entries.append({"type": "reasoning", "id": "rs_imported_1", "summary": [{"type": "summary_text", "text": item["text"]}], "status": "completed"})
        elif kind == "message" and item["role"] == "assistant":
            text = "".join(part["text"] for part in item["parts"] if part["type"] == "text")
            entries.append({"type": "assistant", "content": text, "model_id": "imported"})
        elif kind == "tool_call":
            call = {"id": item["id"], "name": item["name"], "arguments": json.dumps(item["arguments"])}
            last = entries[-1] if entries else None
            if last and last["type"] == "assistant" and not any(e["type"] == "tool_result" for e in entries[entries.index(last):]):
                last.setdefault("tool_calls", []).append(call)
            else:
                entries.append({"type": "assistant", "content": "", "tool_calls": [call], "model_id": "imported"})
        elif kind == "tool_result":
            text = "".join(part["text"] for part in item["content"] if part["type"] == "text")
            entries.append({"type": "tool_result", "tool_call_id": item["callId"], "content": text})
    return entries


def append_fixture(fixture_path, session_dir, reasoning="summary"):
    """Fixture entries appended to a session Grok made itself (session/new with
    the member's rules, no prompt yet): Grok's own system prompt stays first."""
    entries = fixture_entries(fixture_path, reasoning)
    with open(os.path.join(session_dir, "chat_history.jsonl"), "a") as handle:
        for entry in entries:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return {"folder": session_dir, "appended": len(entries)}


def import_fixture(fixture_path, grok_home, cwd, session_id, reasoning="summary"):
    """Fixture -> a new session folder written by hand (no system prompt: Grok adds its own on resume)."""
    entries = fixture_entries(fixture_path, reasoning)
    group = os.path.join(grok_home, "sessions", encode_cwd(cwd))
    folder = os.path.join(group, session_id)
    os.makedirs(folder, exist_ok=False)
    with open(os.path.join(folder, "chat_history.jsonl"), "w") as handle:
        for entry in entries:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    open(os.path.join(folder, "updates.jsonl"), "w").close()
    stamp = now()
    summary = {
        "info": {"id": session_id, "cwd": cwd},
        "session_summary": "provider-switch step 0 import probe",
        "created_at": stamp,
        "updated_at": stamp,
        "num_messages": 0,
        "num_chat_messages": len(entries),
        "current_model_id": "grok-4.7",
        "chat_format_version": 1,
        "grok_home": grok_home,
        "last_active_at": stamp,
        "generated_title": "provider-switch step 0 import probe",
    }
    with open(os.path.join(folder, "summary.json"), "w") as handle:
        json.dump(summary, handle, indent=2)
    return {"folder": folder, "entries": len(entries), "types": [entry["type"] for entry in entries]}


def structure(grok_home):
    """Types and counters of every stored session, no content."""
    root = os.path.join(grok_home, "sessions")
    totals = Counter()
    sessions = 0
    compacted = 0
    with_subagents = 0
    reasoning = Counter()
    for group in os.listdir(root):
        group_path = os.path.join(root, group)
        if not os.path.isdir(group_path):
            continue
        for name in os.listdir(group_path):
            folder = os.path.join(group_path, name)
            history = os.path.join(folder, "chat_history.jsonl")
            if not os.path.isfile(history):
                continue
            sessions += 1
            compacted += os.path.isdir(os.path.join(folder, "compaction_checkpoints"))
            with_subagents += os.path.isdir(os.path.join(folder, "subagents"))
            with open(history) as handle:
                for line in handle:
                    try:
                        entry = json.loads(line)
                    except ValueError:
                        totals["unreadable line"] += 1
                        continue
                    key = entry.get("type")
                    if entry.get("synthetic_reason"):
                        key += "/" + entry["synthetic_reason"]
                    totals[key] += 1
                    if entry.get("type") == "user":
                        for part in entry.get("content") or []:
                            totals["user part " + str(part.get("type"))] += 1
                    if entry.get("type") == "assistant":
                        totals["assistant tool_calls"] += len(entry.get("tool_calls") or [])
                    if entry.get("type") == "reasoning":
                        reasoning["encrypted_content present"] += bool(entry.get("encrypted_content"))
                        reasoning["summary empty"] += not entry.get("summary")
                        reasoning["summary present"] += bool(entry.get("summary"))
    return {"sessions": sessions, "sessionsWithCompaction": compacted, "sessionsWithSubagents": with_subagents, "entries": dict(totals), "reasoning": dict(reasoning)}


def main(argv):
    command = argv[1]
    if command == "export":
        print(json.dumps(history_items(argv[2]), ensure_ascii=False, indent=1))
    elif command == "request":
        print(json.dumps(input_items(json.load(open(argv[2]))["requestBody"]), ensure_ascii=False, indent=1))
    elif command == "compare":
        options = dict(zip(argv[4::2], argv[5::2]))
        print(json.dumps(compare(argv[2], argv[3], int(options.get("--history-drop-last", 0)), int(options.get("--input-drop-last", 0))), indent=1))
    elif command == "markers":
        print(json.dumps(markers(argv[2], argv[3]), indent=1))
    elif command == "import":
        options = argv[6:]
        reasoning = options[options.index("--reasoning") + 1] if "--reasoning" in options else "summary"
        print(json.dumps(import_fixture(argv[2], argv[3], argv[4], argv[5], reasoning), indent=1))
    elif command == "append":
        options = argv[4:]
        reasoning = options[options.index("--reasoning") + 1] if "--reasoning" in options else "summary"
        print(json.dumps(append_fixture(argv[2], argv[3], reasoning), indent=1))
    elif command == "structure":
        print(json.dumps(structure(argv[2]), indent=1))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
