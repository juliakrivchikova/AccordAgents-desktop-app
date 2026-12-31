#!/usr/bin/env python3
"""Writes the step-0 Grok probe inputs into <work>: the temporary GROK_HOME
config (scripted mock, dummy key), the mock's replies and the ACP scenarios.

  python3 -I scenarios.py <work> <fixture.json> <grok> <mock_port> <proxy_port>
"""
import base64
import json
import os
import random
import struct
import sys
import uuid
import zlib

work, fixture, grok, mock_port, proxy_port = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
runs = os.path.join(work, "runs")
home = os.path.join(work, "home")
for folder in (runs, home, *(os.path.join(work, name) for name in ("native", "imported", "newonly", "evict", "picture", "realimport"))):
    os.makedirs(folder, exist_ok=True)

MOCK_URL = f"http://127.0.0.1:{mock_port}/v1"
PROXY_URL = f"http://127.0.0.1:{proxy_port}/v1"

with open(os.path.join(home, "config.toml"), "w") as handle:
    handle.write(f'''# Temporary GROK_HOME for the step-0 probe: no credentials of the User.
# The built-in model is pointed at the local scripted mock with a dummy key;
# the other fields repeat Grok's own catalog for grok-4.7 (~/.grok/models_cache.json, grok 1.0.112).
[model."grok-4.7"]
name = "Grok 4.7"
base_url = "{MOCK_URL}"
api_key = "probe-not-a-real-key"
api_backend = "responses"
context_window = 256000
context_windows = [256000, 500000]
auto_compact_threshold_percent = 80
reasoning_effort = "high"
supports_reasoning_effort = true
system_prompt_label = "Grok 4.7"
agent_type = "grok-build-plan"
compactions_remaining = 1
compaction_at_tokens = true
supports_backend_search = true
''')

with open(os.path.join(work, "native", "alpha.txt"), "w") as handle:
    handle.write("alpha contents line one. Marker N-RESULT-1-A7Q2\n")
if os.path.exists(os.path.join(work, "native", "beta.txt")):
    os.remove(os.path.join(work, "native", "beta.txt"))


def write(name, value):
    with open(os.path.join(runs, name), "w") as handle:
        json.dump(value, handle, indent=1)


def text(value):
    return {"type": "text", "text": value}


def image(data):
    return {"type": "image", "mimeType": "image/png", "data": base64.b64encode(data).decode()}


def noise_png(size):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    generator = random.Random(7)
    raw = bytes(generator.getrandbits(8) for _ in range(size * size * 3))
    rows = b"".join(b"\x00" + raw[y * size * 3:(y + 1) * size * 3] for y in range(size))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")


MOCK_ENV = {"GROK_HOME": home, "XAI_API_KEY": "probe-not-a-real-key", "GROK_MEMORY": "0", "GROK_DISABLE_AUTOUPDATER": "1"}
MOCK_ARGS = ["--cli-chat-proxy-base-url", MOCK_URL, "--xai-api-base-url", MOCK_URL]
REAL_ENV = {"GROK_MEMORY": "0", "GROK_DISABLE_AUTOUPDATER": "1", "GROK_CLI_CHAT_PROXY_BASE_URL": PROXY_URL}
REAL_ARGS = ["--cli-chat-proxy-base-url", PROXY_URL]
ALWAYS_APPROVE = {"yoloMode": True, "autoMode": False}


def scenario(cwd, steps, real=False, **extra):
    return {"cwd": os.path.join(work, cwd), "grok": grok, "env": REAL_ENV if real else MOCK_ENV, "agentArgs": REAL_ARGS if real else MOCK_ARGS,
            "timeoutMs": 300000, "steps": steps, **extra}


probe_image = open(os.path.join(os.path.dirname(os.path.abspath(fixture)), "probe-image.png"), "rb").read()
summary = ("Summary of the conversation so far. Marker N-SUMMARY-1-Z8K3. The user asked for a short tool test: read ./alpha.txt and ./beta.txt "
           "in parallel, then ask which file to open next. alpha.txt has one line; beta.txt does not exist and its read failed. "
           "The assistant asked which file to open next (gamma or delta); the user answered delta. The user then sent a small picture; "
           "the assistant said it is a solid pink square. Nothing is pending. ") * 4

write("replies-native.json", [
    {"match": "N-USER-1-K2F8", "items": [
        {"type": "reasoning", "summary": "Read both files in parallel. Marker N-REASON-1-P4D8", "encrypted_content": "ENC-N-REASON-1-OPAQUE"},
        {"type": "message", "text": "I will read both files at once. Marker N-ASSIST-1-W7H2"},
        {"type": "function_call", "call_id": "call_n_alpha", "name": "read_file", "arguments": {"target_file": "alpha.txt"}},
        {"type": "function_call", "call_id": "call_n_beta", "name": "read_file", "arguments": {"target_file": "beta.txt"}}]},
    {"match": "call_n_beta", "items": [
        {"type": "function_call", "call_id": "call_n_question", "name": "ask_user_question", "arguments": {"questions": [{
            "question": "Which file should I open next? Marker N-QUESTION-1-H5B2",
            "options": [{"label": "gamma", "description": "Option marker N-OPTION-1-R3E5"}, {"label": "delta", "description": "Option marker N-OPTION-2-V8M1"}]}]}}]},
    {"match": "call_n_question", "items": [{"type": "message", "text": "alpha has one line; beta is missing; you chose delta. Marker N-ASSIST-2-N1Q6"}]},
    {"match": "N-USER-2-D9S4", "items": [{"type": "message", "text": "It is a solid pink square. Marker N-ASSIST-3-G9U2"}]},
    {"match": "faithful, concise summary", "items": [{"type": "message", "text": summary}]},
    {"match": "N-USER-3-P3L7", "items": [{"type": "message", "text": "OK. Marker N-ASSIST-4-T1T1"}]},
])
write("native.json", scenario("native", [
    {"op": "new", "meta": ALWAYS_APPROVE},
    {"op": "prompt", "blocks": [text(
        "Probe marker N-USER-1-K2F8. This is a short tool test. In ONE response, call read_file on ./alpha.txt and on ./beta.txt in parallel "
        "(beta.txt does not exist, that is expected). After both results, call ask_user_question once with the question 'Which file next? "
        "N-QUESTION-1-H5B2' and the two options 'gamma' and 'delta'. Then reply with one short sentence. Use no other tools.")]},
    {"op": "prompt", "blocks": [image(probe_image), text("Probe marker N-USER-2-D9S4. What color is this picture? Answer in at most four words.")]},
    {"op": "prompt", "blocks": [text("/compact")]},
    {"op": "prompt", "blocks": [text("Probe marker N-USER-3-P3L7. Reply with just OK.")]},
], defaultAnswer="delta"))

import_id = str(uuid.uuid4())
with open(os.path.join(runs, "import-session-id.txt"), "w") as handle:
    handle.write(import_id)
write("replies-import.json", [
    {"match": "C-USER-1-Q1W2", "items": [{"type": "message", "text": "OK. Marker C-ASSIST-1-E4R5"}]},
    {"match": "C-USER-2-T6Y7", "items": [{"type": "message", "text": "OK again. Marker C-ASSIST-2-U8I9"}]},
    {"match": "C-USER-3-A1S2", "items": [{"type": "message", "text": "OK. Marker C-ASSIST-3-D3F4"}]},
])
resume = {"op": "resume", "sessionId": import_id, "meta": ALWAYS_APPROVE}
write("import-a.json", scenario("imported", [resume, {"op": "prompt", "blocks": [text("Probe marker C-USER-1-Q1W2. Reply with just OK.")]}]))
write("import-b.json", scenario("imported", [resume, {"op": "prompt", "blocks": [text("Probe marker C-USER-2-T6Y7. Reply with just OK.")]}]))
write("load-imported.json", scenario("imported", [{"op": "load", "sessionId": import_id, "meta": ALWAYS_APPROVE}]))
write("newonly.json", scenario("newonly", [{"op": "new", "meta": {**ALWAYS_APPROVE, "rules": "Member instruction marker R-RULE-1-N3W4."}}]))
write("append-resume.json", scenario("newonly", [{"op": "resume", "meta": ALWAYS_APPROVE},
                                                 {"op": "prompt", "blocks": [text("Probe marker C-USER-3-A1S2. Reply with just OK.")]}]))

write("replies-evict.json", [
    {"match": "E-USER-1-I1M1", "items": [{"type": "message", "text": "Noise. Marker E-ASSIST-1"}]},
    {"match": "E-USER-2-I2M2", "items": [{"type": "message", "text": "OK. Marker E-ASSIST-2"}]},
])
write("evict-1.json", scenario("evict", [{"op": "new", "meta": ALWAYS_APPROVE},
                                         {"op": "prompt", "blocks": [image(noise_png(128)), text("Probe marker E-USER-1-I1M1. What is this? Answer briefly.")]}]))
write("evict-2.json", scenario("evict", [{"op": "resume", "meta": ALWAYS_APPROVE},
                                         {"op": "prompt", "blocks": [text("Probe marker E-USER-2-I2M2. Reply with just OK.")]}]))

# A picture a tool returns: Grok's own read_file on a picture, then a turn that sends the history again.
with open(os.path.join(work, "picture", "picture.png"), "wb") as handle:
    handle.write(probe_image)
write("replies-picture.json", [
    {"match": "P-USER-1-J4K5", "items": [{"type": "function_call", "call_id": "call_p_read", "name": "read_file", "arguments": {"target_file": "picture.png"}}]},
    {"match": "call_p_read", "items": [{"type": "message", "text": "Seen. Marker P-ASSIST-1"}]},
    {"match": "P-USER-2-L6M7", "items": [{"type": "message", "text": "OK. Marker P-ASSIST-2"}]},
])
write("picture.json", scenario("picture", [{"op": "new", "meta": ALWAYS_APPROVE},
                                           {"op": "prompt", "blocks": [text("Probe marker P-USER-1-J4K5. Read ./picture.png.")]},
                                           {"op": "prompt", "blocks": [text("Probe marker P-USER-2-L6M7. Reply with just OK.")]}]))

real_id = str(uuid.uuid4())
with open(os.path.join(runs, "real-session-id.txt"), "w") as handle:
    handle.write(real_id)
real_resume = {"op": "resume", "sessionId": real_id, "meta": ALWAYS_APPROVE}
low = {"op": "config", "configId": "reasoning_effort", "value": "low"}
write("real-a.json", scenario("realimport", [real_resume, low, {"op": "prompt", "blocks": [text("Probe marker C-USER-1-Q1W2. Reply with just OK.")]}], real=True))
write("real-b.json", scenario("realimport", [real_resume, low, {"op": "prompt", "blocks": [text("Probe marker C-USER-2-T6Y7. Reply with just OK.")]}], real=True))
write("billing.json", scenario("realimport", [{"op": "request", "method": "_x.ai/billing", "params": {}, "keepResult": True}], real=True,
                                env={"GROK_MEMORY": "0", "GROK_DISABLE_AUTOUPDATER": "1"}, agentArgs=[]))
print(json.dumps({"work": work, "importSessionId": import_id, "realSessionId": real_id}))
