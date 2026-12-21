"""Export one agy conversation from its own store, and check the export against the request agy sent.

  venv/bin/python exportConversation.py <descriptors.pb> <conversation.db> [<requests.jsonl> <seq>]

Prints JSON: `items` (the neutral sequence, fixture-like, from the steps since the latest CHECKPOINT,
or all of them), `checkpoint` (what agy kept at the latest compaction), `context` (the model input of
agy's latest generation as agy itself recorded it in gen_metadata: CortexStepGeneratorMetadata.chat_model
.message_prompts, its output message last) and, given a mock log and a request number, `compare`: the
Gemini API `contents` rebuilt from that record by the rules observed in agy 1.6.0, compared with the body
agy really sent.
"""
import base64
import json
import sys

import agyStore

DUMMY_SIGNATURE = base64.b64encode(b"skip_thought_signature_validator").decode()


def step_items(step, media_by_call):
    kind = step.get("type", "").replace("CORTEX_STEP_TYPE_", "")
    status = step.get("status", "").replace("CORTEX_STEP_STATUS_", "")
    items = []
    if kind == "USER_INPUT":
        user = step.get("user_input", {})
        parts = [{"type": "text", "text": user.get("user_response", "")}]
        for item in user.get("items", []):
            if "text" not in item:
                parts.append({"type": "other", "keys": sorted(item)})
        for media in user.get("media", []):
            parts.append({"type": "image", "mimeType": media.get("mime_type"), "sha256": media.get("intrinsic_metadata", {}).get("sha256")})
        items.append({"type": "message", "role": "user", "parts": parts})
    elif kind == "PLANNER_RESPONSE":
        planner = step.get("planner_response", {})
        if planner.get("thinking"):
            items.append({"type": "reasoning", "text": planner["thinking"]})
        if planner.get("response"):
            items.append({"type": "message", "role": "assistant", "parts": [{"type": "text", "text": planner["response"]}]})
        for call in planner.get("tool_calls", []):
            items.append({"type": "tool_call", "id": call.get("id"), "name": call.get("name"),
                          "arguments": json.loads(call.get("arguments_json") or "{}"),
                          **({"signature": call["thinking_signature"]} if call.get("thinking_signature") else {})})
    elif kind in ("GENERIC", "ERROR_MESSAGE") or step.get("metadata", {}).get("tool_call"):
        call = step.get("metadata", {}).get("tool_call", {})
        generic = step.get("generic", {})
        result = generic.get("result", {})
        error = step.get("error", {})
        content = [{"type": "text", "text": result.get("result") or error.get("full_error") or error.get("short_error") or ""}]
        for media in result.get("media", []):
            content.append({"type": "image", "mimeType": media.get("mime_type"), "sha256": media.get("intrinsic_metadata", {}).get("sha256")})
            media_by_call[call.get("id")] = media
        item = {"type": "tool_result", "callId": call.get("id"), "name": call.get("name"), "status": status, "content": content}
        if status == "ERROR":
            item["isError"] = True
        answered = step.get("completed_interactions")
        if answered:
            item["interaction"] = answered
        items.append(item)
    elif kind == "SYSTEM_MESSAGE":
        message = step.get("system_message", {})
        items.append({"type": "system_message", "text": message.get("message", ""), "hidden": message.get("render_info", {}).get("hidden", False)})
    elif kind == "CHECKPOINT":
        checkpoint = step.get("checkpoint", {})
        items.append({"type": "checkpoint", "summary": checkpoint.get("session_summary"), "userRequests": [request.get("text") for request in checkpoint.get("captured_user_requests", [])],
                      "includedStepIndexEnd": checkpoint.get("included_step_index_end")})
    else:
        items.append({"type": "other_step", "stepType": kind, "status": status, "keys": sorted(key for key in step if key not in ("type", "status", "metadata"))})
    return items


def media_data(media, inline_by_sha):
    sha = media.get("intrinsic_metadata", {}).get("sha256")
    if sha in inline_by_sha:
        return inline_by_sha[sha]
    path = media.get("uri") or media.get("source_uri") or ""
    path = path[len("file://"):] if path.startswith("file://") else path
    try:
        return base64.b64encode(open(path, "rb").read()).decode()
    except OSError:
        return None


def gemini_contents(messages, media_by_call, family="gemini", inline_by_sha=None):
    """agy 1.6.0's own record -> the `contents` it sends, on both routes (GEMINI_API_KEY and Cloud Code v1internal).
    family "gemini": tool results in role "model", the first call of a response without a signature gets Gemini's
    documented dummy one, thought text is not sent. family "claude": tool results in role "user", signed thinking
    goes back as a `thought` text part and its signature rides on the response text part."""
    inline_by_sha = inline_by_sha or {}
    result_role = "model" if family == "gemini" else "user"
    contents = []
    call_names = {}
    for message in messages:
        source = message.get("source", "").replace("CHAT_MESSAGE_SOURCE_", "")
        if source == "USER":
            parts = [{"text": message.get("prompt", "")}]
            for media in message.get("media", []):
                parts.append({"inlineData": {"mimeType": media.get("mime_type"), "data": media_data(media, inline_by_sha)}})
            contents.append({"role": "user", "parts": parts})
        elif source == "SYSTEM":
            parts = []
            signed_thinking = family == "claude" and message.get("thinking") and message.get("thinking_signature")
            if signed_thinking:
                parts.append({"text": message["thinking"], "thought": True})
            if message.get("prompt"):
                parts.append({"text": message["prompt"], **({"thoughtSignature": message["thinking_signature"]} if signed_thinking else {})})
            for position, call in enumerate(message.get("tool_calls", [])):
                call_names[call.get("id")] = call.get("name")
                part = {"functionCall": {"args": json.loads(call.get("arguments_json") or "{}"), "id": call.get("id"), "name": call.get("name")}}
                if call.get("thinking_signature"):
                    part["thoughtSignature"] = call["thinking_signature"]  # bytes field: MessageToDict gives base64 already
                elif position == 0 and family == "gemini":
                    part["thoughtSignature"] = DUMMY_SIGNATURE
                parts.append(part)
            contents.append({"role": "model", "parts": parts})
        elif source == "TOOL":
            key = "error" if message.get("tool_result_is_error") else "output"
            response = {"id": message.get("tool_call_id"), "name": call_names.get(message.get("tool_call_id")), "response": {key: message.get("prompt", "")}}
            media = media_by_call.get(message.get("tool_call_id"))
            if media and message.get("media"):
                response["parts"] = [{"inlineData": {"data": media.get("inline_data"), "mimeType": media.get("mime_type")}}]
            part = {"functionResponse": response}
            previous = contents[-1] if contents else None
            if previous and previous["role"] == result_role and all("functionResponse" in item for item in previous["parts"]):
                previous["parts"].append(part)
            else:
                contents.append({"role": result_role, "parts": [part]})
        else:
            contents.append({"role": "unknown:" + source, "parts": [{"text": message.get("prompt", "")}]})
    return contents


def main():
    descriptors, db_path = sys.argv[1], sys.argv[2]
    schemas = agyStore.Schemas(descriptors)
    conversation = agyStore.read_conversation(schemas, db_path)
    steps = [entry["step"] for entry in conversation["steps"]]
    checkpoints = [index for index, step in enumerate(steps) if step.get("type") == "CORTEX_STEP_TYPE_CHECKPOINT"]
    media_by_call = {}
    all_items = [item for step in steps for item in step_items(step, media_by_call)]
    since = checkpoints[-1] if checkpoints else 0
    items = [item for step in steps[since:] for item in step_items(step, {})]
    latest = next((generation for generation in reversed(conversation["generations"]) if generation["meta"].get("chat_model", {}).get("message_prompts")), None)
    context = latest["meta"]["chat_model"]["message_prompts"] if latest else []
    out = {
        "stepCount": len(steps),
        "checkpoints": checkpoints,
        "items": items,
        "allItemsCount": len(all_items),
        "context": [{"source": message.get("source"), "stepIdx": message.get("step_idx"), "prompt": message.get("prompt", ""),
                     **({"toolCalls": message["tool_calls"]} if message.get("tool_calls") else {}),
                     **({"toolCallId": message["tool_call_id"]} if message.get("tool_call_id") else {}),
                     **({"isError": True} if message.get("tool_result_is_error") else {}),
                     **({"thinking": message["thinking"]} if message.get("thinking") else {}),
                     **({"media": message["media"]} if message.get("media") else {})} for message in context],
        "contextGeneration": latest["idx"] if latest else None,
    }
    if len(sys.argv) > 4:
        log, seq = sys.argv[3], int(sys.argv[4])
        record = next(json.loads(line) for line in open(log) if json.loads(line)["seq"] == seq)
        body = record["body"]
        route = "ccpa" if isinstance(body.get("request"), dict) else "gemini-api"
        sent = (body["request"] if route == "ccpa" else body)["contents"]
        model = body.get("model") if route == "ccpa" else record.get("path", "")
        family = "claude" if "claude" in (model or "") else "gemini"
        inline_by_sha = {}
        for step in steps:
            for media in step.get("user_input", {}).get("media", []):
                if media.get("inline_data"):
                    inline_by_sha[media.get("intrinsic_metadata", {}).get("sha256")] = media["inline_data"]
        rebuilt = gemini_contents(context[:-1], media_by_call, family, inline_by_sha)
        out["compare"] = {"route": route, "family": family, "seq": seq, "sentContents": len(sent), "rebuiltContents": len(rebuilt), "equal": sent == rebuilt,
                          "firstDifference": next((index for index, (left, right) in enumerate(zip(sent, rebuilt)) if left != right), None)}
    json.dump(out, sys.stdout, indent=1, ensure_ascii=False)


main()
