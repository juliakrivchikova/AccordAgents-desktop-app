import { errorText } from "../components/review/review-conversation-data";
import type { AppState } from "./app-state";

export function createRepoActions(state: AppState) {
  async function selectRepo(): Promise<void> {
    const selected = await window.consensus.selectRepoDirectory();
    if (!selected) return;
    chooseNewChatFolder(selected);
    await inspectRepo(selected);
  }

  function chooseNewChatFolder(path: string): void {
    state.setRepoPath(path);
    state.setRepoInfo(undefined);
    state.setNewChatFolder({ repoPath: path });
  }

  function keepNewChatBranch(): void {
    state.setNewChatFolder({ repoPath: state.repoPath });
  }

  async function inspectRepo(path: string = state.repoPath, options: { remember?: boolean } = {}): Promise<void> {
    if (!path.trim()) return;
    state.setError(undefined);
    try {
      const info = await window.consensus.inspectRepo(path.trim());
      state.setRepoInfo(info);
      if (!info.error && options.remember !== false) {
        await rememberRepoPath(info.repoPath || path.trim());
      }
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  async function rememberRepoPath(path: string): Promise<void> {
    const normalized = path.trim();
    if (!normalized) return;
    try {
      await window.consensus.updateLastRepoPath(normalized);
      state.setSettings((current) => ({ ...current, lastRepoPath: normalized }));
    } catch (caught) {
      state.setError(errorText(caught));
    }
  }

  return { selectRepo, chooseNewChatFolder, keepNewChatBranch, inspectRepo, rememberRepoPath };
}
