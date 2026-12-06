import { isRepoFileOpenAction } from "../../../../shared/fileEditors";
import type { RepoFileOpenAction } from "../../../../shared/types";
import type { StoredSettings } from "../types";

export function normalizeRepoFileOpenAction(action: unknown): RepoFileOpenAction | undefined {
  return isRepoFileOpenAction(action) ? action : undefined;
}

/**
 * The file panel became the default click on 2026-10-30. A fresh install
 * defaults to "panel"; an explicit saved choice (including "Ask every time",
 * stored as undefined with repoFileOpenPanelMigrated: true) is kept as-is.
 */
export function mergeRepoFileOpenSettings(settings: StoredSettings): Pick<StoredSettings, "repoFileOpenAction" | "repoFileOpenPanelMigrated"> {
  const action = normalizeRepoFileOpenAction(settings.repoFileOpenAction);
  if (settings.repoFileOpenPanelMigrated === true) {
    return { repoFileOpenAction: action, repoFileOpenPanelMigrated: true };
  }
  return { repoFileOpenAction: action ?? "panel", repoFileOpenPanelMigrated: true };
}

export function normalizeBetaUpdates(value: unknown): boolean {
  return value === true;
}
