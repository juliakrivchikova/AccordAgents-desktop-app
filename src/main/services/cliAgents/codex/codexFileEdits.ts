import path from "node:path";

import { hunksOfUnifiedDiff, type ReportedFileEdit } from "../../../../shared/fileChanges";
import { asRecord, stringField } from "../runs/records";

/** The edits of a finished Codex file change (its `changes`: `path`,
 *  `kind` add, delete or update with `move_path`, and `diff`: the new
 *  file's text for add, the removed file's for delete, a unified diff for
 *  update). Relative paths are taken in the folder Codex runs in. */
export function codexFileEdits(changes: unknown, cwd: string | undefined): ReportedFileEdit[] {
  if (!Array.isArray(changes)) return [];
  const absolute = (file: string): string => (cwd ? path.resolve(cwd, file) : file);
  const edits: ReportedFileEdit[] = [];
  for (const entry of changes) {
    const record = asRecord(entry);
    const file = record ? stringField(record, "path") : undefined;
    if (!record || !file) continue;
    const kindRecord = asRecord(record.kind);
    const kind = stringField(record, "kind") ?? stringField(kindRecord ?? {}, "type");
    const diff = stringField(record, "diff") ?? "";
    if (kind === "add") {
      edits.push({ path: absolute(file), edit: { kind: "create" } });
    } else if (kind === "delete") {
      edits.push({ path: absolute(file), edit: { kind: "delete", oldText: diff } });
    } else if (kind === "update") {
      const hunks = hunksOfUnifiedDiff(diff);
      if (!hunks) continue;
      const movePath = stringField(kindRecord ?? {}, "move_path") ?? stringField(kindRecord ?? {}, "movePath");
      edits.push(movePath
        ? { path: absolute(movePath), movedFrom: absolute(file), edit: { kind: "hunks", hunks } }
        : { path: absolute(file), edit: { kind: "hunks", hunks } });
    }
  }
  return edits;
}
