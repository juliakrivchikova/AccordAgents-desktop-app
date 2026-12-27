import type { MachineMirrorBootstrapResult, MachineMirrorInspection } from "../../../shared/machineInstall";

export const MIRROR_CREATED_MESSAGE = "The project was copied to the machine. From now on it is the machine's own working copy; it will not be overwritten by another copy.";

/** What a copy does with a project the machine has already: nothing, and
 *  why. Undefined when the machine has none and a copy is made. */
export function existingMirrorResult(inspection: MachineMirrorInspection): MachineMirrorBootstrapResult | undefined {
  if (inspection.state === "dirty") {
    return {
      inspection,
      action: "refused",
      message: `The machine's copy of this project has ${inspection.dirtyPaths.length} uncommitted change${inspection.dirtyPaths.length === 1 ? "" : "s"}. It was left untouched; commit or push them on the machine first.`
    };
  }
  if (inspection.state === "clean" || inspection.state === "directory") {
    return {
      inspection,
      action: "reused",
      message: inspection.worktrees.length
        ? `The machine already has this project (${inspection.worktrees.length} worktree${inspection.worktrees.length === 1 ? "" : "s"} beside it). Nothing was copied.`
        : "The machine already has this project. Nothing was copied."
    };
  }
  if (inspection.state === "unknown") {
    return {
      inspection,
      action: "refused",
      message: "The machine's copy of this project could not be read; it was left untouched."
    };
  }
  return undefined;
}
