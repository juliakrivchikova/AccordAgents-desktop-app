"""Write the step-0 fixture into agy's own store as a new conversation (NOT a supported agy interface:
agy 1.6.0 has no import; this tests whether a conversation written into its SQLite store is taken by
`--conversation <id>` / ACP `session/load`).

  venv/bin/python buildImportedConversation.py <descriptors.pb> <template.db> <fixture.json> <image.png> <out-dir> [<conversation-id>]

The template is any conversation agy itself wrote (its trajectory/executor metadata rows are reused;
its steps are replaced). Prints the new conversation id. Mapping (fixture -> gemini_coder.Step):
user message -> USER_INPUT (text, and an image as user_input.media inline), reasoning + assistant text +
tool calls of one turn -> one PLANNER_RESPONSE (thinking, response, tool_calls with the fixture's own ids
and names), tool_result -> GENERIC step for that call (isError -> status ERROR + error.full_error), in the
fixture's order (here: the parallel results in reverse order).
"""
import hashlib
import json
import shutil
import sqlite3
import sys
import time
import uuid
from pathlib import Path

import agyStore

STEP_TYPE = {"USER_INPUT": 14, "PLANNER_RESPONSE": 15, "GENERIC": 132}
STATUS_DONE = 3
STATUS_ERROR = 7


def main():
    descriptors, template_db, fixture_path, image_path, out_dir = sys.argv[1:6]
    conversation_id = sys.argv[6] if len(sys.argv) > 6 else str(uuid.uuid4())
    trajectory_id = str(uuid.uuid4())
    schemas = agyStore.Schemas(descriptors)
    Step = schemas.message(agyStore.STEP)
    template = agyStore.open_read_only(template_db)
    rows = {index: payload for index, payload in template.execute("select idx, step_payload from steps")}
    kinds = {index: step_type for index, step_type in template.execute("select idx, step_type from steps")}
    user_template = Step.FromString(rows[min(index for index, kind in kinds.items() if kind == 14)])
    planner_template = Step.FromString(rows[min(index for index, kind in kinds.items() if kind == 15)])
    fixture = json.loads(Path(fixture_path).read_text())
    image = Path(image_path).read_bytes()
    execution_id = str(uuid.uuid4())
    steps = []

    def stamp(step):
        index = len(steps)
        now = time.time()
        step.metadata.created_at.seconds = int(now)
        step.metadata.created_at.nanos = int((now % 1) * 1e9)
        step.metadata.execution_id = execution_id
        info = step.metadata.source_trajectory_step_info
        info.trajectory_id = trajectory_id
        info.cascade_id = conversation_id
        info.step_index = index
        step.metadata.model_api_content_id = uuid.uuid4().hex
        steps.append(step)
        return step

    def new_user(parts):
        step = Step()
        step.CopyFrom(user_template)
        user = step.user_input
        text = "\n".join(part["text"] for part in parts if part["type"] == "text")
        user.user_response = text
        del user.items[:]
        user.items.add().text = text
        del user.media[:]
        for part in parts:
            if part["type"] == "image":
                assert hashlib.sha256(image).hexdigest() == part["sha256"]
                media = user.media.add()
                media.mime_type = part["mimeType"]
                media.inline_data = image
                media.display_name = part["path"]
                media.intrinsic_metadata.sha256 = part["sha256"]
                media.intrinsic_metadata.size_bytes = len(image)
        stamp(step)

    open_planner = {}

    def planner():
        if "step" not in open_planner:
            step = Step()
            step.CopyFrom(planner_template)
            response = step.planner_response
            response.Clear()
            open_planner["step"] = step
        return open_planner["step"]

    def close_planner():
        step = open_planner.pop("step", None)
        if step is not None:
            step.planner_response.modified_response = step.planner_response.response
            stamp(step)

    calls = {}
    for item in fixture["items"]:
        kind = item["type"]
        if kind == "message" and item["role"] == "user":
            close_planner()
            new_user(item["parts"])
        elif kind == "reasoning":
            planner().planner_response.thinking = item["text"]
        elif kind == "message" and item["role"] == "assistant":
            if "step" in open_planner and (open_planner["step"].planner_response.response or open_planner["step"].planner_response.tool_calls):
                close_planner()
            planner().planner_response.response = "\n".join(part["text"] for part in item["parts"])
        elif kind == "tool_call":
            call = planner().planner_response.tool_calls.add()
            call.id = item["id"]
            call.name = item["name"]
            call.arguments_json = json.dumps(item["arguments"], separators=(",", ":"))
            calls[item["id"]] = item
        elif kind == "tool_result":
            close_planner()
            step = Step()
            step.type = STEP_TYPE["GENERIC"]
            call = calls[item["callId"]]
            step.metadata.source = planner_template.metadata.source
            step.metadata.tool_call.id = call["id"]
            step.metadata.tool_call.name = call["name"]
            step.metadata.tool_call.arguments_json = json.dumps(call["arguments"], separators=(",", ":"))
            for key, value in call["arguments"].items():
                step.generic.args[key] = value if isinstance(value, str) else json.dumps(value, separators=(",", ":"))
            text = "\n".join(part["text"] for part in item["content"] if part["type"] == "text")
            if item.get("isError"):
                step.status = STATUS_ERROR
                step.error.short_error = text
                step.error.full_error = text
                step.generic.result.SetInParent()
            else:
                step.status = STATUS_DONE
                step.generic.result.result = text
            stamp(step)
            continue
        if kind != "tool_result":
            pass
    close_planner()

    for step in steps:
        if step.type in (STEP_TYPE["USER_INPUT"], STEP_TYPE["PLANNER_RESPONSE"]):
            step.status = STATUS_DONE

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / f"{conversation_id}.db"
    shutil.copyfile(template_db, target)
    db = sqlite3.connect(target)
    db.execute("delete from steps")
    db.execute("delete from gen_metadata")
    db.execute("delete from parent_references")
    old_trajectory, old_conversation = db.execute("select trajectory_id, cascade_id from trajectory_meta").fetchone()
    db.execute("update trajectory_meta set trajectory_id = ?, cascade_id = ?", (trajectory_id, conversation_id))
    for table, key in (("trajectory_metadata_blob", "id"), ("executor_metadata", "idx")):
        for row_key, data in db.execute(f"select {key}, data from {table}").fetchall():
            patched = (data or b"").replace(old_conversation.encode(), conversation_id.encode()).replace(old_trajectory.encode(), trajectory_id.encode())
            db.execute(f"update {table} set data = ? where {key} = ?", (patched, row_key))
    for index, step in enumerate(steps):
        db.execute(
            "insert into steps (idx, step_type, status, has_subtrajectory, metadata, error_details, permissions, task_details, render_info, step_payload, step_format) values (?,?,?,?,?,?,?,?,?,?,0)",
            (index, step.type, step.status, False, step.metadata.SerializeToString(),
             step.error.SerializeToString() if step.HasField("error") else None,
             None, None, None, step.SerializeToString()),
        )
    db.commit()
    db.execute("pragma journal_mode=delete")
    db.close()
    print(conversation_id)


main()
