export type PullRequestState = "open" | "draft" | "merged" | "closed" | "unavailable";

export type PullRequestChecksState = "passing" | "failing" | "pending" | "none";

export type PullRequestReviewState = "approved" | "changes_requested" | "review_required" | "none";

export type PullRequestSource = "branch" | "chat" | "task";

export type ChatPullRequestsAuthState = "ok" | "gh_missing" | "auth_required" | "error";

export interface PullRequestRef {
  key: string;
  host: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
}

export interface ChatPullRequestItem extends PullRequestRef {
  title: string;
  bodyPreview?: string;
  state: PullRequestState;
  checks?: PullRequestChecksState;
  checksSummary?: string;
  review?: PullRequestReviewState;
  author?: string;
  headBranch?: string;
  baseBranch?: string;
  updatedAt?: string;
  sources: PullRequestSource[];
}

export interface ListChatPullRequestsRequest {
  conversationId: string;
  refresh?: boolean;
}

export interface ListChatPullRequestsResult {
  items: ChatPullRequestItem[];
  /** Repository pull requests URL when a GitHub remote is known for this chat. */
  repoUrl?: string;
  /** Inspected local checkout identity (`host/owner/repo#branch`) so error fallbacks never retain stale rows from another branch. */
  checkoutKey?: string;
  authState: ChatPullRequestsAuthState;
  error?: string;
  multiRepo: boolean;
}
