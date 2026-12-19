"""Read agy's own conversation store (agy 1.6.0): one SQLite file per conversation in
~/.gemini/antigravity-cli/conversations/<id>.db. Its blobs are protobuf; the schemas are the ones
compiled into the agy binary (extractDescriptors.py, then patch_edition: protoc/python protobuf
take edition 2023 at most, the genai files say 2024).

steps.step_payload      -> gemini_coder.Step              (third_party/gemini_coder/proto/trajectory.proto)
gen_metadata.data       -> exa.cortex_pb.CortexStepGeneratorMetadata (chat_model.system_prompt and
                           message_prompts: the model input of that generation, kept whole only for the
                           latest generation; older rows keep usage only)
executor_metadata.data  -> exa.cortex_pb.ExecutorMetadata
trajectory_metadata_blob-> (see TRAJECTORY_METADATA)

Needs python protobuf (a throwaway venv: python3 -m venv venv && venv/bin/pip install protobuf==5.29.3).
"""
import sqlite3
from pathlib import Path

from google.protobuf import descriptor_pb2, descriptor_pool, message_factory
from google.protobuf.json_format import MessageToDict

STEP = "gemini_coder.Step"
GEN = "exa.cortex_pb.CortexStepGeneratorMetadata"
EXECUTOR = "exa.cortex_pb.ExecutorMetadata"


class Schemas:
    def __init__(self, descriptor_set_path):
        file_set = descriptor_pb2.FileDescriptorSet()
        file_set.ParseFromString(Path(descriptor_set_path).read_bytes())
        self.pool = descriptor_pool.DescriptorPool()
        files = {item.name: item for item in file_set.file}
        added = set()

        def add(name):
            if name in added or name not in files:
                return
            added.add(name)
            for dependency in files[name].dependency:
                add(dependency)
            try:
                self.pool.Add(files[name])
            except Exception:  # noqa: BLE001 - a file that does not build is left out
                pass

        for name in files:
            add(name)
        self.classes = {}

    def message(self, full_name):
        if full_name not in self.classes:
            self.classes[full_name] = message_factory.GetMessageClass(self.pool.FindMessageTypeByName(full_name))
        return self.classes[full_name]

    def decode(self, full_name, blob):
        message = self.message(full_name)()
        message.ParseFromString(blob or b"")
        return message

    def to_dict(self, full_name, blob):
        message = self.decode(full_name, blob)
        self._drop_unknown_any(message)
        return MessageToDict(message, preserving_proto_field_name=True, descriptor_pool=self.pool)

    def _drop_unknown_any(self, message):
        """Any payloads whose type agy's binary did not register in a buildable file are cleared
        (their type_url is kept under the field as `type_url`)."""
        for field, value in message.ListFields():
            if field.message_type is None:
                continue
            values = value if field.label == field.LABEL_REPEATED else [value]
            if field.message_type.GetOptions().map_entry:
                values = [entry for entry in value.values()] if hasattr(value, "values") else []
                values = [item for item in values if hasattr(item, "ListFields")]
            for item in values:
                if item.DESCRIPTOR.full_name == "google.protobuf.Any":
                    type_name = item.type_url.split("/")[-1]
                    try:
                        self.pool.FindMessageTypeByName(type_name)
                    except KeyError:
                        item.value = b""
                else:
                    self._drop_unknown_any(item)


def open_read_only(db_path):
    return sqlite3.connect(f"file:{db_path}?mode=ro&immutable=1", uri=True)


def read_conversation(schemas, db_path):
    db = open_read_only(db_path)
    steps = []
    for index, step_type, status, payload, step_format in db.execute(
        "select idx, step_type, status, step_payload, step_format from steps order by idx"
    ):
        steps.append({"idx": index, "step_type": step_type, "status": status, "format": step_format,
                      "step": schemas.to_dict(STEP, payload) if step_format == 0 else None, "raw": payload})
    generations = []
    for index, data, size in db.execute("select idx, data, size from gen_metadata order by idx"):
        generations.append({"idx": index, "bytes": len(data or b""), "size": size, "meta": schemas.to_dict(GEN, data)})
    meta = db.execute("select trajectory_id, cascade_id, trajectory_type, source from trajectory_meta").fetchall()
    return {"steps": steps, "generations": generations, "trajectory_meta": meta}
