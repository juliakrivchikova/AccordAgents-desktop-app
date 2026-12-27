"""Structure-only survey of the conversations already in agy's store (no content is printed): how many
decode with agy 1.6.0's schemas, step kinds, compactions, whether the latest generation keeps the whole
model input, signatures and media. Read-only (SQLite immutable mode).
  venv/bin/python surveyStore.py <descriptors.pb> <conversations-dir> [<exclude-ids-file>]"""
import collections
import json
import sys
from pathlib import Path

import agyStore


def main():
    descriptors, folder = sys.argv[1], Path(sys.argv[2])
    exclude = set()
    if len(sys.argv) > 3:
        exclude = {line.split()[0] for line in Path(sys.argv[3]).read_text().splitlines() if line.strip()}
    schemas = agyStore.Schemas(descriptors)
    totals = collections.Counter()
    step_kinds = collections.Counter()
    step_formats = collections.Counter()
    ceilings = collections.Counter()
    sources = collections.Counter()
    for path in sorted(folder.glob("*.db")):
        if path.stem in exclude:
            continue
        totals["conversations"] += 1
        try:
            db = agyStore.open_read_only(path)
            rows = db.execute("select step_type, step_format, step_payload from steps").fetchall()
            generations = db.execute("select data from gen_metadata order by idx").fetchall()
        except Exception:  # noqa: BLE001
            totals["unreadable_sqlite"] += 1
            continue
        totals["steps"] += len(rows)
        failed = 0
        has_checkpoint = False
        has_signature = False
        has_media = False
        has_thinking = False
        for step_type, step_format, payload in rows:
            step_formats[step_format] += 1
            if step_format != 0:
                continue
            try:
                step = schemas.decode(agyStore.STEP, payload)
            except Exception:  # noqa: BLE001
                failed += 1
                continue
            kind = schemas.pool.FindEnumTypeByName("exa.cortex_pb.CortexStepType").values_by_number.get(step.type)
            name = kind.name.replace("CORTEX_STEP_TYPE_", "") if kind else str(step.type)
            step_kinds[name] += 1
            if name == "CHECKPOINT":
                has_checkpoint = True
            if step.HasField("planner_response"):
                response = step.planner_response
                has_thinking |= bool(response.thinking)
                has_signature |= any(call.thinking_signature for call in response.tool_calls) or bool(response.thinking_signature)
            if step.HasField("user_input") and len(step.user_input.media):
                has_media = True
        totals["steps_not_decoded"] += failed
        totals["with_checkpoint"] += has_checkpoint
        totals["with_signature"] += has_signature
        totals["with_thinking"] += has_thinking
        totals["with_user_media"] += has_media
        latest_full = None
        for (data,) in generations:
            meta = schemas.decode(agyStore.GEN, data)
            if len(meta.chat_model.message_prompts):
                latest_full = meta
            ceiling = meta.chat_model.chat_start_metadata.context_window_metadata.max_context_tokens
            if ceiling:
                ceilings[ceiling] += 1
        totals["latest_generation_keeps_model_input"] += latest_full is not None
        totals["no_generation_rows"] += not generations
        meta_rows = db.execute("select source from trajectory_meta").fetchall()
        for (source,) in meta_rows:
            sources[source] += 1
    print(json.dumps({"totals": totals, "step_kinds": step_kinds.most_common(), "step_formats": step_formats,
                      "compaction_ceilings_seen": ceilings.most_common(), "trajectory_sources": sources}, indent=1, default=str))


main()
