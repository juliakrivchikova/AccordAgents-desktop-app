import { RecentReads } from "./recentReads";
import { FOLDER_BUSY_REASON, folderBusy } from "../../../shared/newChat";
import { ipcMain } from "electron";
import type { GitDiffRequest, GitRepoInfo, GitSwitchBranchRequest, ListChatPullRequestsRequest, RepoFileSearchRequest } from "../../../shared/types";
import type { DesktopApp } from "../desktopApp";

export function registerGitIpc(desktopApp: DesktopApp): void {
  const inspections = new RecentReads<GitRepoInfo>(2_000, 32);
  ipcMain.handle("git:inspect-repo", (_event, repoPath: string) =>
    inspections.read(repoPath.trim(), () => desktopApp.gitService.inspectRepo(repoPath), info => !info.error));

  ipcMain.handle("git:switch-branch", async (_event, request: GitSwitchBranchRequest) => {
    // A switch changes the whole working tree: refused while a chat works
    // anywhere in it, in this folder or in another folder of the same tree.
    const running = (await desktopApp.storageService.listConversations()).filter((summary) => summary.repoPath && (summary.running || summary.replyPending));
    if (folderBusy(running, request.repoPath)) throw new Error(FOLDER_BUSY_REASON);
    const root = running.length ? await desktopApp.gitService.worktreeRoot(request.repoPath) : undefined;
    for (const summary of root ? running : []) {
      if (await desktopApp.gitService.worktreeRoot(summary.repoPath!) === root) throw new Error(FOLDER_BUSY_REASON);
    }
    try { return await desktopApp.gitService.switchBranch(request.repoPath, request.branch); }
    finally { inspections.clear(); }
  });

  ipcMain.handle("git:get-diff", (_event, request: GitDiffRequest) => desktopApp.gitService.getDiff(request));
  ipcMain.handle("git:list-chat-pull-requests", (_event, request: ListChatPullRequestsRequest) =>
    desktopApp.pullRequestsService.listChatPullRequests(request));

  ipcMain.handle("git:search-repo-files", async (_event, request: RepoFileSearchRequest) => {
    const conversationId = typeof request?.conversationId === "string" ? request.conversationId : "";
    const query = typeof request?.query === "string" ? request.query : "";
    const limit = typeof request?.limit === "number" ? request.limit : undefined;
    const repoPath = conversationId
      ? (await desktopApp.storageService.getConversation(conversationId))?.repoPath ?? ""
      : typeof request?.repoPath === "string" ? request.repoPath.trim() : "";
    return repoPath ? desktopApp.gitService.searchRepoFiles(repoPath, query, limit) : [];
  });
}
