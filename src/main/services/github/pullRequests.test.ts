import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { TASK_LIST_MAX } from "../../../shared/tasks";
import type { ChatMessage, Conversation } from "../../../shared/types";
import { CommandError } from "../command";
import { resolveSqliteExecutable } from "../sqliteCli";
import { StorageService } from "../storage";
import {
  classifyPullRequestChecks,
  extractPullRequestRefsFromText,
  formatGhRepoArg,
  isTrustedGitHubLookupHost,
  parseGitHubRemoteUrl,
  pullRequestBodyPreview,
  sortChatPullRequests
} from "./pullRequestHelpers";
import { defaultRunGh, PullRequestsService, type PullRequestsServiceDeps } from "./pullRequests";

const SQLITE_EXECUTABLE = resolveSqliteExecutable({ appPath: process.cwd() });

const ghOk = (args: string[], stdout: string) => ({
  command: "gh", args, stdout, stderr: "", exitCode: 0, timedOut: false
});

test("extractPullRequestRefsFromText and parseGitHubRemoteUrl handle leading-dot repos, SSH aliases, GH_HOST, and reject spoofed/foreign inputs", () => {
  const text = [
    "Opened https://github.com/Acme/App/pull/42 and https://github.com/acme/.github/pull/15.",
    "Duplicate [PR](https://GITHUB.COM/acme/app/pull/42/files#diff-1)",
    "Enterprise https://corp.ghe.com/team/core/pull/7 and https://github.corp.local/a/b/pull/9",
    "https://github.com.evil.com/acme/app/pull/50 https://github.io/acme/app/pull/51 https://foo.github.io/acme/app/pull/52",
    "https://github.com/./app/pull/53 https://github.com/../app/pull/54 https://github.com/acme/./pull/55 https://github.com/acme/../pull/56",
    "https://github.com/-flag/app/pull/57 https://github.com/acme/-flag/pull/58 https://gitlab.com/acme/app/pull/101 https://github.com/acme/app/pull/0 https://github.com/acme/app/pull/12abc"
  ].join("\n");

  const refs = extractPullRequestRefsFromText(text);
  assert.deepEqual(refs.map((ref) => [ref.key, ref.url]), [
    ["github.com/acme/app#42", "https://github.com/Acme/App/pull/42"],
    ["github.com/acme/.github#15", "https://github.com/acme/.github/pull/15"],
    ["corp.ghe.com/team/core#7", "https://corp.ghe.com/team/core/pull/7"],
    ["github.corp.local/a/b#9", "https://github.corp.local/a/b/pull/9"]
  ]);
  assert.equal(formatGhRepoArg("GitHub.com", "Acme", "App"), "github.com/Acme/App");
  assert.equal(isTrustedGitHubLookupHost("github.com", new Set()), true);
  assert.equal(isTrustedGitHubLookupHost("corp.ghe.com", new Set()), true);
  assert.equal(isTrustedGitHubLookupHost("github.evil.example", new Set()), false);
  assert.equal(isTrustedGitHubLookupHost("github.corp.local", new Set(["github.corp.local"])), true);

  assert.deepEqual(parseGitHubRemoteUrl("git@github.com:/Acme/.github.git"), {
    host: "github.com", owner: "Acme", repo: ".github", webUrl: "https://github.com/Acme/.github"
  });
  assert.equal(parseGitHubRemoteUrl("git@github-nagatachi:acme/app.git"), undefined);
  assert.deepEqual(parseGitHubRemoteUrl("git@github-nagatachi:acme/app.git", "github.com"), {
    host: "github.com", owner: "acme", repo: "app", webUrl: "https://github.com/acme/app"
  });
  assert.deepEqual(parseGitHubRemoteUrl("git@git.corp.example:team/api.git", undefined, new Set(["git.corp.example"])), {
    host: "git.corp.example", owner: "team", repo: "api", webUrl: "https://git.corp.example/team/api"
  });
  assert.equal(parseGitHubRemoteUrl("https://github.com.evil.com/acme/app.git"), undefined);
  assert.equal(parseGitHubRemoteUrl("https://github.io/acme/app.git"), undefined);
  assert.equal(parseGitHubRemoteUrl("git@gitlab.com:acme/app.git"), undefined);
  assert.equal(parseGitHubRemoteUrl("ftp://github.com/acme/app"), undefined);
});

test("classifyPullRequestChecks and sortChatPullRequests follow status priority", () => {
  assert.deepEqual(classifyPullRequestChecks([]), { state: "none" });
  assert.deepEqual(classifyPullRequestChecks([{ conclusion: "SUCCESS" }, { state: "PENDING" }]), { state: "pending", summary: "1 of 2 running" });
  assert.deepEqual(classifyPullRequestChecks([{ conclusion: "SUCCESS" }, { state: "FAILURE" }]), { state: "failing", summary: "1 of 2 failed" });
  assert.deepEqual(classifyPullRequestChecks([{ conclusion: "SUCCESS" }, { conclusion: "SKIPPED" }]), { state: "passing", summary: "2 passed" });
  const sorted = sortChatPullRequests([
    { key: "github.com/a/b#1", host: "github.com", owner: "a", repo: "b", number: 1, url: "", title: "Closed", state: "closed", sources: ["branch"] },
    { key: "github.com/a/b#2", host: "github.com", owner: "a", repo: "b", number: 2, url: "", title: "Chat open", state: "open", sources: ["chat"] },
    { key: "github.com/a/b#3", host: "github.com", owner: "a", repo: "b", number: 3, url: "", title: "Branch open", state: "open", sources: ["branch"] },
    { key: "github.com/a/b#4", host: "github.com", owner: "a", repo: "b", number: 4, url: "", title: "Draft", state: "draft", sources: ["task"] }
  ]);
  assert.deepEqual(sorted.map((item) => item.number), [3, 2, 4, 1]);
});

function makeGitStub(options: {
  branch?: string;
  pushRemote?: string;
  trackingRemote?: string;
  trackingMerge?: string;
  pushDefault?: string;
  remoteUrl?: string;
  remotes?: Record<string, string>;
  defaultHead?: string;
} = {}): PullRequestsServiceDeps["runGit"] {
  const branch = options.branch ?? "feat-sidebar";
  const remoteUrl = options.remoteUrl ?? "git@github.com:acme/app.git";
  return async (_cwd, args) => {
    if (args[0] === "branch" && args[1] === "--show-current") {
      return branch ? { stdout: `${branch}\n`, exitCode: 0 } : { stdout: "", exitCode: 0 };
    }
    if (args[0] === "config" && args[1] === "--get") {
      if (args[2] === "push.default") return options.pushDefault ? { stdout: `${options.pushDefault}\n`, exitCode: 0 } : { stdout: "", exitCode: 1 };
      if (args[2]?.endsWith(".pushRemote")) return options.pushRemote ? { stdout: `${options.pushRemote}\n`, exitCode: 0 } : { stdout: "", exitCode: 1 };
      if (args[2]?.endsWith(".remote")) return options.trackingRemote ? { stdout: `${options.trackingRemote}\n`, exitCode: 0 } : { stdout: "", exitCode: 1 };
      if (args[2]?.endsWith(".merge")) return options.trackingMerge ? { stdout: `${options.trackingMerge}\n`, exitCode: 0 } : { stdout: "", exitCode: 1 };
    }
    if (args[0] === "remote" && args[1] === "get-url") {
      const name = args[2] ?? "origin";
      const url = options.remotes?.[name] ?? (name === "origin" ? remoteUrl : undefined);
      return url ? { stdout: `${url}\n`, exitCode: 0 } : { stdout: "", exitCode: 2 };
    }
    if (args[0] === "symbolic-ref") {
      return options.defaultHead !== undefined
        ? (options.defaultHead ? { stdout: `${options.defaultHead}\n`, exitCode: 0 } : { stdout: "", exitCode: 1 })
        : { stdout: "origin/main\n", exitCode: 0 };
    }
    return { stdout: "", exitCode: 1 };
  };
}

function makeDeps(overrides: Partial<PullRequestsServiceDeps> = {}): PullRequestsServiceDeps {
  return {
    getConversationAccess: async () => ({
      kind: "chat", repoPath: "/repo", mainSessionParticipantId: "p-main", participants: [{ id: "p-main" }]
    }),
    listConversationPullRequestTexts: async () => [],
    runGit: makeGitStub(),
    listChatTasks: async () => ({ ok: true, value: { tasks: [] } } as never),
    getAgentEnv: async () => ({}),
    runGh: async (args) => ghOk(args, "[]"),
    resolveSshHost: async () => undefined,
    now: () => 1_000_000,
    ...overrides
  };
}

test("a failed gh command strips GH_DEBUG and never exposes partial PR bodies on stdout or stderr", async () => {
  const seenEnvs: NodeJS.ProcessEnv[] = [];
  const stdoutService = new PullRequestsService(makeDeps({
    getAgentEnv: async () => ({ GH_DEBUG: "api", GH_TOKEN: "tok" }),
    runGh: async (args, env) => {
      seenEnvs.push(env);
      throw new CommandError("gh timed out", {
        ...ghOk(args, ' [{"body":"private notes about gh auth login'), timedOut: true, exitCode: null
      });
    }
  }));
  const stdoutRes = await stdoutService.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(stdoutRes.authState, "error");
  assert.equal(stdoutRes.error, "gh timed out");
  assert.equal(seenEnvs[0]?.GH_DEBUG, undefined);

  const stderrService = new PullRequestsService(makeDeps({
    runGh: async (args) => {
      throw new CommandError("gh failed", {
        ...ghOk(args, ""), stderr: '* Request at 2026-12-21\n< HTTP/2.0 200 OK\n{"body":"TOP_SECRET_MARKER_BEYOND_240"}\nHTTP 502', exitCode: 1
      });
    }
  }));
  const stderrFirst = await stderrService.listChatPullRequests({ conversationId: "chat-1" });
  const stderrCached = await stderrService.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(stderrFirst.error, "gh failed");
  assert.equal(stderrCached.error, "gh failed");
  assert.ok(!stderrFirst.error?.includes("TOP_SECRET_MARKER_BEYOND_240"));

  // Real subprocess boundary: inherited process.env.GH_DEBUG must not reach spawned gh (requires exactEnv: true).
  if (process.platform !== "win32") {
    const binDir = await mkdtemp(path.join(tmpdir(), "pr-gh-shim-"));
    const prevDebug = process.env.GH_DEBUG;
    try {
      const shim = path.join(binDir, "gh");
      await writeFile(shim, '#!/bin/sh\nif [ -n "$GH_DEBUG" ]; then echo "* Request at 2026-12-21" >&2; echo \'{"body":"LEAKED"}\' >&2; exit 1; fi\necho "HTTP 401: Bad credentials" >&2\nexit 1\n', "utf8");
      await chmod(shim, 0o755);
      process.env.GH_DEBUG = "api";
      const realService = new PullRequestsService(makeDeps({
        runGh: (args, env) => defaultRunGh(args, { ...env, PATH: `${binDir}:/usr/bin:/bin` }),
        getAgentEnv: async () => ({ GH_DEBUG: "api" })
      }));
      const realRes = await realService.listChatPullRequests({ conversationId: "chat-1" });
      assert.equal(realRes.authState, "auth_required", "exactEnv drops inherited GH_DEBUG so HTTP 401 still classifies as auth_required");
    } finally {
      if (prevDebug === undefined) delete process.env.GH_DEBUG;
      else process.env.GH_DEBUG = prevDebug;
      await rm(binDir, { recursive: true, force: true });
    }
  }
});

test("PullRequestsService qualifies --repo, filters fork PRs, defers 100-check rollups, coalesces calls, and respects cache", async () => {
  const ghCalls: string[][] = [];
  const taskRequests: unknown[] = [];
  let clock = 1_000_000;
  const service = new PullRequestsService(makeDeps({
    now: () => clock,
    listConversationPullRequestTexts: async () => [
      "See https://github.com/acme/app/pull/10 and https://github.com/acme/other/pull/99 and https://github.evil.example/x/y/pull/77"
    ],
    listChatTasks: async (req) => {
      taskRequests.push(req);
      return { ok: true, value: { tasks: [{ links: [{ label: "PR", url: "https://github.com/acme/app/pull/10" }] }] } } as never;
    },
    runGh: async (args) => {
      ghCalls.push(args);
      await new Promise((r) => setTimeout(r, 10));
      if (args[1] === "list") {
        return ghOk(args, JSON.stringify([
          {
            number: 10, title: "Branch PR", state: "OPEN", isDraft: false, isCrossRepository: false,
            body: "<!-- template\nnotes -->\r\n## Summary\n\n- [x] Redesigns **the** `side_panel` with [links](https://example.com) and <img src=\"a\">.\n",
            headRefName: "feat-sidebar", baseRefName: "beta", url: "https://github.com/acme/app/pull/10",
            author: { login: "alice" }, updatedAt: "2026-12-20T10:00:00Z",
            statusCheckRollup: [{ conclusion: "SUCCESS" }], reviewDecision: "APPROVED"
          },
          { number: 11, title: "Fork PR", state: "OPEN", isDraft: false, isCrossRepository: true },
          { number: 12, title: "Truncated checks PR", state: "OPEN", isDraft: false, isCrossRepository: false, statusCheckRollup: Array.from({ length: 100 }, () => ({ conclusion: "SUCCESS" })) }
        ]));
      }
      if (args[2] === "12") {
        return ghOk(args, JSON.stringify({
          number: 12, title: "Truncated checks PR", state: "OPEN", isDraft: false, body: "<!-- template -->",
          statusCheckRollup: [{ conclusion: "SUCCESS" }, { state: "FAILURE" }]
        }));
      }
      return ghOk(args, JSON.stringify({
        number: 99, title: "Other repo PR", state: "MERGED", isDraft: false, url: "javascript:alert(1)",
        body: "🚀" + "x".repeat(240)
      }));
    }
  }));

  const [first, concurrent] = await Promise.all([
    service.listChatPullRequests({ conversationId: "chat-1" }),
    service.listChatPullRequests({ conversationId: "chat-1" })
  ]);
  assert.deepEqual(taskRequests[0], { action: "list", project: "/repo", chat: "chat-1", doneLimit: TASK_LIST_MAX });
  assert.equal(first.authState, "ok");
  assert.equal(first.multiRepo, true);
  assert.equal(first.repoUrl, "https://github.com/acme/app/pulls");
  assert.equal(first.checkoutKey, "github.com/acme/app#feat-sidebar");
  assert.ok(ghCalls.every((args) => args[args.indexOf("--json") + 1]?.split(",").includes("body")));
  assert.deepEqual(first.items.map((item) => item.bodyPreview), [
    "Summary Redesigns the side_panel with links and .", undefined, undefined, "🚀" + "x".repeat(238) + "…"
  ]);
  assert.equal(pullRequestBodyPreview("Reject ages < 18 and > 65; items.map((x) => x.id)"), "Reject ages < 18 and > 65; items.map((x) => x.id)");
  assert.equal(pullRequestBodyPreview("🚀" + "x".repeat(239)), "🚀" + "x".repeat(239));
  assert.ok(first.items.every((item) => !("body" in item)));
  assert.ok(ghCalls.every((args) => args.includes("github.com/acme/app") || args.includes("github.com/acme/other")));
  assert.ok(ghCalls.every((args) => !args.join(" ").includes("evil.example")));
  assert.deepEqual(concurrent.items.map((item) => [item.key, item.state, item.checks, item.sources]), [
    ["github.com/acme/app#10", "open", "passing", ["branch", "chat", "task"]],
    ["github.com/acme/app#12", "open", "failing", ["branch"]],
    ["github.evil.example/x/y#77", "unavailable", undefined, ["chat"]],
    ["github.com/acme/other#99", "merged", undefined, ["chat"]]
  ]);
  assert.equal(first.items.find((item) => item.number === 99)?.url, "https://github.com/acme/other/pull/99");
  assert.equal(ghCalls.length, 3);

  clock += 30_000;
  await service.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(ghCalls.length, 3);
  await service.listChatPullRequests({ conversationId: "chat-1", refresh: true });
  assert.equal(ghCalls.length, 6);
});

test("PullRequestsService follows gh branch rules, skips default branch, enforces origin trust, retries unconfigured SSH alias, and invalidates incomplete overflow cache", async () => {
  // 1. Default branch (`dev` matching `origin/dev`) makes zero gh calls.
  let defaultGhCalls = 0;
  const defaultService = new PullRequestsService(makeDeps({
    runGit: makeGitStub({ branch: "dev", defaultHead: "origin/dev" }),
    runGh: async (args) => { defaultGhCalls += 1; return ghOk(args, "[]"); }
  }));
  assert.equal((await defaultService.listChatPullRequests({ conversationId: "chat-1" })).items.length, 0);
  assert.equal(defaultGhCalls, 0);

  // 2. Branch created from `origin/beta` (unset push.default) queries local `feat-x`, NOT `beta`;
  //    local-only tracking (`remote = "."`) queries `topic`, NOT `release`;
  //    `push.default = upstream` queries the tracked `feat-upstream`.
  const headFor = async (gitOpts: Parameters<typeof makeGitStub>[0]): Promise<string | undefined> => {
    const calls: string[][] = [];
    const svc = new PullRequestsService(makeDeps({
      runGit: makeGitStub(gitOpts),
      runGh: async (args) => { calls.push(args); return ghOk(args, "[]"); }
    }));
    await svc.listChatPullRequests({ conversationId: "chat-1" });
    return calls[0]?.[calls[0]!.indexOf("--head") + 1];
  };
  assert.equal(await headFor({ branch: "feat-x", trackingRemote: "origin", trackingMerge: "refs/heads/beta" }), "feat-x");
  assert.equal(await headFor({ branch: "topic", trackingRemote: ".", trackingMerge: "refs/heads/release" }), "topic");
  assert.equal(await headFor({ branch: "review", trackingRemote: "origin", trackingMerge: "refs/heads/feat-upstream", pushDefault: "upstream" }), "feat-upstream");
  assert.equal(await headFor({ branch: "review", pushRemote: "origin", trackingRemote: "origin", trackingMerge: "refs/heads/feat-upstream", pushDefault: "upstream" }), "feat-upstream");
  assert.equal(await headFor({ branch: "review", trackingRemote: "origin", trackingMerge: "refs/pull/42/head" }), undefined, "skips gh pr checkout special PR ref");

  // 3. Tracking remote does NOT replace origin in Enterprise trust policy.
  const trustCalls: string[][] = [];
  const trustService = new PullRequestsService(makeDeps({
    runGit: makeGitStub({
      branch: "review", trackingRemote: "partner", trackingMerge: "refs/heads/feat",
      remotes: { origin: "git@github.corp.local:org/core.git", partner: "git@github.partner.local:ext/fork.git" },
      defaultHead: "partner/main"
    }),
    listConversationPullRequestTexts: async () => ["https://github.corp.local/org/core/pull/7 https://github.partner.local/ext/fork/pull/8"],
    runGh: async (args) => { trustCalls.push(args); return ghOk(args, JSON.stringify({ number: 7, title: "Origin GHE PR", state: "OPEN", isDraft: false })); }
  }));
  const trustRes = await trustService.listChatPullRequests({ conversationId: "chat-1" });
  assert.ok(trustCalls.every((args) => !args.join(" ").includes("partner.local")));
  assert.deepEqual(trustRes.items.map((item) => [item.key, item.state]), [["github.corp.local/org/core#7", "open"], ["github.partner.local/ext/fork#8", "unavailable"]]);

  // 4. Repository-level notFound on branch discovery surfaces authState="error" (not masked as ok).
  const repoNotFound = new PullRequestsService(makeDeps({
    runGit: makeGitStub({ branch: "feat-x", defaultHead: "" }),
    runGh: async (args) => {
      throw new CommandError("404", { command: "gh", args, stdout: "", stderr: "Could not resolve to a Repository", exitCode: 1, timedOut: false });
    }
  }));
  assert.equal((await repoNotFound.listChatPullRequests({ conversationId: "chat-1" })).authState, "error");

  // 5. `ssh -G` echoing the unconfigured alias itself is treated as unresolved and retried on refresh.
  let sshAttempts = 0;
  const sshService = new PullRequestsService(makeDeps({
    getAgentEnv: async () => ({ GH_HOST: "git.corp.example" }),
    runGit: makeGitStub({ branch: "feat-x", remoteUrl: "git@corp-alias:team/app.git", defaultHead: "origin/main" }),
    resolveSshHost: async () => { sshAttempts += 1; return sshAttempts === 1 ? "corp-alias" : "git.corp.example"; }
  }));
  assert.equal((await sshService.listChatPullRequests({ conversationId: "chat-1" })).repoUrl, undefined);
  assert.equal((await sshService.listChatPullRequests({ conversationId: "chat-1", refresh: true })).repoUrl, "https://git.corp.example/team/app/pulls");

  // 6. Overflow refresh failure invalidates prior successful branch cache so subsequent passive read retries.
  let overflowPhase = 0;
  const overflowPayloads = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: `Closed ${i + 1}`, state: "CLOSED", isDraft: false, isCrossRepository: false }));
  const overflowService = new PullRequestsService(makeDeps({
    runGh: async (args) => {
      if (args.includes("open")) {
        overflowPhase += 1;
        if (overflowPhase === 2) throw new CommandError("502", { command: "gh", args, stdout: "", stderr: "HTTP 502", exitCode: 1, timedOut: false });
        return ghOk(args, JSON.stringify([{ number: 200, title: overflowPhase === 1 ? "Initial Open" : "Recovered Open", state: "OPEN", isDraft: false, isCrossRepository: false }]));
      }
      return ghOk(args, JSON.stringify(overflowPayloads));
    }
  }));
  assert.equal((await overflowService.listChatPullRequests({ conversationId: "chat-1" })).items[0]?.title, "Initial Open");
  assert.equal((await overflowService.listChatPullRequests({ conversationId: "chat-1", refresh: true })).authState, "error");
  const recovered = await overflowService.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(recovered.authState, "ok");
  assert.equal(recovered.items[0]?.title, "Recovered Open", "stale pre-error branch cache was invalidated");
});

test("PullRequestsService protects cloud parity, stale epochs, newer viewCache precedence, per-host auth, and negative cache", async () => {
  const ghCalls: string[][] = [];
  let clock = 2_000_000;
  const cloudService = new PullRequestsService(makeDeps({
    now: () => clock,
    getConversationAccess: async () => ({
      kind: "chat", repoPath: "/repo", mainSessionParticipantId: "p-main", participants: [{ id: "p-main", cloudRun: { provider: "aws" } }]
    }),
    listConversationPullRequestTexts: async () => ["https://github.com/acme/app/pull/1 https://github.com/acme/private/pull/3 https://github.com/acme/app/pull/2"],
    runGh: async (args) => {
      ghCalls.push(args);
      if (args[2] === "1") throw new CommandError("404", { command: "gh", args, stdout: "", stderr: "HTTP 404: Could not resolve to a PullRequest", exitCode: 1, timedOut: false });
      if (args[2] === "3") throw new CommandError("404", { command: "gh", args, stdout: "", stderr: "Could not resolve to a Repository", exitCode: 1, timedOut: false });
      return ghOk(args, JSON.stringify({ number: 2, title: "Healthy cloud PR", state: "OPEN", isDraft: false }));
    }
  }));
  const cloudResult = await cloudService.listChatPullRequests({ conversationId: "chat-cloud" });
  assert.ok(ghCalls.every((args) => args[1] !== "list"));
  assert.equal(cloudResult.authState, "ok");
  assert.deepEqual(cloudResult.items.map((item) => [item.number, item.state]), [[2, "open"], [1, "unavailable"], [3, "unavailable"]]);

  // Synchronized stale branch vs newer view refresh: verifies BOTH seedViewCache epoch guard AND branch hydration preferring newer viewCache.
  let branchListStarted!: () => void;
  const startedPromise = new Promise<void>((resolve) => { branchListStarted = resolve; });
  let releaseBranch!: () => void;
  const branchGate = new Promise<void>((resolve) => { releaseBranch = resolve; });
  let detached = false;
  let branchListCalls = 0;
  const epochService = new PullRequestsService(makeDeps({
    now: () => clock,
    runGit: async (cwd, args) => makeGitStub({ branch: detached ? "" : "feat-sidebar" })(cwd, args),
    listConversationPullRequestTexts: async () => ["https://github.com/acme/app/pull/50"],
    runGh: async (args) => {
      if (args[1] === "list") {
        branchListCalls += 1;
        branchListStarted();
        await branchGate;
        return ghOk(args, JSON.stringify([{ number: 50, title: "Stale Open", state: "OPEN", isDraft: false, isCrossRepository: false }]));
      }
      return ghOk(args, JSON.stringify({ number: 50, title: "Fresh Merged", state: "MERGED", isDraft: false }));
    }
  }));
  const slowBranch = epochService.listChatPullRequests({ conversationId: "chat-1" });
  await startedPromise;
  detached = true;
  await epochService.listChatPullRequests({ conversationId: "chat-2", refresh: true });
  releaseBranch();
  const branchRes = await slowBranch;
  assert.equal(branchListCalls, 1, "branch discovery actually ran");
  assert.equal(branchRes.items[0]?.title, "Fresh Merged", "branch hydration prefers newer viewCache");
  assert.equal((await epochService.listChatPullRequests({ conversationId: "chat-2" })).items[0]?.title, "Fresh Merged", "stale branch did not overwrite viewCache");
  detached = false;
  assert.equal((await epochService.listChatPullRequests({ conversationId: "chat-1" })).items[0]?.title, "Fresh Merged", "branch cache hit also respects newer viewCache");

  // Overlapping view refresh: slow non-refresh view cannot overwrite newer refresh view.
  let viewAttempt = 0;
  let view1Started!: () => void;
  const view1Ready = new Promise<void>((resolve) => { view1Started = resolve; });
  let releaseView1!: () => void;
  const view1Gate = new Promise<void>((resolve) => { releaseView1 = resolve; });
  const viewOverlap = new PullRequestsService(makeDeps({
    now: () => clock,
    runGit: makeGitStub({ branch: "" }),
    listConversationPullRequestTexts: async () => ["https://github.com/acme/app/pull/60"],
    runGh: async (args) => {
      viewAttempt += 1;
      if (viewAttempt === 1) { view1Started(); await view1Gate; return ghOk(args, JSON.stringify({ number: 60, title: "Old View", state: "OPEN", isDraft: false })); }
      return ghOk(args, JSON.stringify({ number: 60, title: "New View", state: "MERGED", isDraft: false }));
    }
  }));
  const slowView = viewOverlap.listChatPullRequests({ conversationId: "chat-1" });
  await view1Ready;
  await viewOverlap.listChatPullRequests({ conversationId: "chat-1", refresh: true });
  releaseView1();
  await slowView;
  assert.equal((await viewOverlap.listChatPullRequests({ conversationId: "chat-1" })).items[0]?.title, "New View");

  // Per-host auth isolation + short-circuit + clickable unavailable links + negative cache + task outage copy.
  let authSpawns = 0;
  const authService = new PullRequestsService(makeDeps({
    now: () => clock,
    runGit: makeGitStub({ branch: "" }),
    listConversationPullRequestTexts: async () => [
      "https://corp.ghe.com/team/core/pull/1 https://github.com/acme/app/pull/11 https://github.com/acme/app/pull/12 https://github.com/acme/app/pull/13 https://github.com/acme/app/pull/14 https://github.com/acme/app/pull/15"
    ],
    runGh: async (args) => {
      if (args.includes("corp.ghe.com/team/core")) return ghOk(args, JSON.stringify({ number: 1, title: "GHE OK", state: "OPEN", isDraft: false }));
      authSpawns += 1;
      throw new CommandError("auth", { command: "gh", args, stdout: "", stderr: "gh auth login", exitCode: 4, timedOut: false });
    }
  }));
  const authRes = await authService.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(authRes.authState, "auth_required");
  assert.equal(authRes.items.find((item) => item.host === "corp.ghe.com")?.state, "open");
  const unavailable = authRes.items.filter((item) => item.host === "github.com");
  assert.equal(unavailable.length, 5);
  assert.ok(unavailable.every((item) => item.state === "unavailable" && item.url.startsWith("https://github.com/")));
  assert.ok(authSpawns <= 4);
  const spawnsAfter = authSpawns;
  await authService.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(authSpawns, spawnsAfter);

  const unconfigured = new PullRequestsService(makeDeps({
    runGit: makeGitStub({ branch: "" }),
    listChatTasks: async () => ({ ok: false, error: { code: "server_unavailable", message: "This device is not linked to your server." } })
  }));
  assert.equal((await unconfigured.listChatPullRequests({ conversationId: "chat-1" })).authState, "ok");

  const brokenTasks = new PullRequestsService(makeDeps({
    runGit: makeGitStub({ branch: "" }),
    listConversationPullRequestTexts: async () => ["https://github.com/acme/app/pull/8"],
    listChatTasks: async () => ({ ok: false, error: { code: "server_unavailable", message: "Your server could not be reached, so tasks were not read." } }),
    runGh: async (args) => ghOk(args, JSON.stringify({ number: 8, title: "Surviving PR", state: "OPEN", isDraft: false }))
  }));
  const brokenRes = await brokenTasks.listChatPullRequests({ conversationId: "chat-1" });
  assert.equal(brokenRes.authState, "error");
  assert.equal(brokenRes.error, "Could not load task pull request links.");
  assert.equal(brokenRes.items[0]?.number, 8);
});

test("StorageService finds off-page fileChanges safely (skipping non-array files) and projects only message/interim PR texts", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "side-panel-sql-"));
  try {
    const db = new StorageService({ dbPath: path.join(dir, "test.sqlite3"), sqliteExecutable: SQLITE_EXECUTABLE });
    const messages: ChatMessage[] = [
      {
        id: "m-1", role: "participant", participantId: "p-1", status: "done",
        content: "Edited files, PR https://github.com/acme/app/pull/5", createdAt: "2026-12-20T09:00:00.000Z",
        metadata: { fileChanges: { files: [{ path: "/repo/src/a.ts", displayPath: "src/a.ts", status: "modified", additions: 3, deletions: 1 }] } }
      },
      {
        id: "m-bad", role: "participant", participantId: "p-1", status: "done",
        content: "Corrupted fileChanges shape", createdAt: "2026-12-20T09:03:00.000Z",
        metadata: { fileChanges: { files: "not-an-array" as never } }
      },
      {
        id: "m-2", role: "participant", participantId: "p-1", status: "done",
        content: "Tool output only", createdAt: "2026-12-20T09:05:00.000Z",
        metadata: {
          interimPosts: [{ id: "ip-1", createdAt: "2026-12-20T09:04:00.000Z", content: "Opened https://github.com/acme/app/pull/6" }],
          activityEvents: [{ id: "ae-1", kind: "tool", title: "https://github.com/acme/app/pull/999", status: "done" } as never]
        }
      }
    ];
    await db.saveConversation({
      id: "chat-sql", title: "SQL test", kind: "chat", repoPath: "/repo/sql",
      createdAt: messages[0]!.createdAt, updatedAt: messages[2]!.createdAt, messages,
      metadata: { mainSessionParticipantId: "p-1", participants: [{ id: "p-1", handle: "main", roleConfigId: "role-1", kind: "claude-code", homeMachineId: "m-1" }] },
      findings: []
    } as unknown as Conversation);

    assert.equal((await db.conversationAccess("chat-sql"))?.repoPath, "/repo/sql");
    assert.equal((await db.findLatestFileChangesMessage("chat-sql"))?.id, "m-1");
    assert.equal(await db.findLatestFileChangesMessage("missing-chat"), undefined);
    const texts = await db.listConversationPullRequestTexts("chat-sql");
    assert.deepEqual(texts.flatMap((text) => extractPullRequestRefsFromText(text)).map((ref) => ref.number).sort((a, b) => a - b), [5, 6]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
