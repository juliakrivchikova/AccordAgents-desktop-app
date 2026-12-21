import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { sessionsMemberActivity } from "../../../shared/mainSessionView";
import type { ArtifactSummary, ChatBackgroundTask, ChatMessage, ChatParticipant, Conversation, ListChatPullRequestsResult } from "../../../shared/types";
import { ChatMembersPanel } from "../chat/chat-members-panel";
import { ChatBackgroundTasksContext } from "../chat/chat-roster-status";
import { SubagentProvidersContext } from "../chat/subagent-providers-context";
import { FileChangesPanelContext } from "../files/file-panel-context";
import { SideBackgroundTasksSection } from "./side-background-tasks-section";
import { SideChangesSection } from "./side-changes-section";
import { buildSidePanelMcpSummary, classifyMcpServerStatus } from "./side-panel-mcp-data";
import { pullRequestSideStatus, SidePullRequestsSection } from "./side-pull-requests-section";

const noop = (): void => undefined;

function participant(id: string, handle: string, kind: ChatParticipant["kind"]): ChatParticipant {
  return { id, handle, roleConfigId: "role-1", kind };
}

function mount(element: JSX.Element): { host: HTMLDivElement; render: (next: JSX.Element) => void; done: () => void } {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (next: JSX.Element): void => domAct(() => root.render(<TooltipProvider>{next}</TooltipProvider>));
  render(element);
  return { host, render, done: () => { domAct(() => root.unmount()); host.remove(); } };
}

function click(node: Element | null | undefined): void {
  assert.ok(node, "expected element to exist");
  domAct(() => (node as HTMLElement).click());
}

test("buildSidePanelMcpSummary normalizes Codex ready -> connected, avoids false Mixed, uses provider label for main session, and flags uninstrumented CLIs", () => {
  assert.deepEqual(classifyMcpServerStatus(undefined), { normalizedStatus: "unknown", statusLabel: "Reported" });
  assert.deepEqual(classifyMcpServerStatus("ready"), { normalizedStatus: "connected", statusLabel: "Connected" });
  assert.deepEqual(classifyMcpServerStatus("authenticationRequired"), { normalizedStatus: "needs-auth", statusLabel: "Needs auth" });
  assert.deepEqual(classifyMcpServerStatus("starting"), { normalizedStatus: "pending", statusLabel: "Pending" });
  assert.deepEqual(classifyMcpServerStatus("notStarted"), { normalizedStatus: "pending", statusLabel: "Pending" });
  assert.deepEqual(classifyMcpServerStatus("disabled"), { normalizedStatus: "disabled", statusLabel: "Disabled" });
  assert.deepEqual(classifyMcpServerStatus("cancelled"), { normalizedStatus: "failed", statusLabel: "Cancelled" });
  assert.deepEqual(classifyMcpServerStatus("custom-beta"), { normalizedStatus: "unknown", statusLabel: "custom-beta" });

  const participants: ChatParticipant[] = [
    participant("p-claude", "main", "claude-code"),
    participant("p-codex", "codex", "codex-cli"),
    participant("p-stale", "switched", "codex-cli"),
    participant("p-agy", "agy", "gemini-cli")
  ];
  const conversation: Pick<Conversation, "metadata"> = {
    metadata: {
      mainSessionParticipantId: "p-claude",
      agentToolSurfaceByParticipant: {
        "p-claude": {
          source: "claude-code",
          updatedAt: "2026-12-20T10:00:00.000Z",
          moreServers: 2,
          mcpServers: [
            { name: "Accord_Agents", status: "connected" },
            { name: "linear", status: "connected", toolCount: 5 },
            { name: "context7", status: "connected" },
            { name: "Sentry", status: "failed" },
            { name: "sentry", status: "connected" }
          ]
        },
        "p-codex": {
          source: "codex-cli",
          updatedAt: "2026-12-20T10:05:00.000Z",
          moreServers: 2,
          mcpServers: [
            { name: "linear", status: "authenticationRequired" },
            { name: "context7", status: "ready" },
            { name: "bare" }
          ]
        },
        "p-stale": {
          source: "claude-code",
          updatedAt: "2026-12-20T09:00:00.000Z",
          mcpServers: [{ name: "stale-server", status: "failed" }]
        }
      }
    }
  };

  const summary = buildSidePanelMcpSummary(conversation, participants, (id) => id === "p-codex" ? "Custom title" : "");
  assert.equal(summary.hasAnyReport, true);
  assert.equal(summary.omittedServers, 2, "uses max rather than double-counting across participants");
  assert.equal(summary.latestUpdatedAt, "2026-12-20T10:05:00.000Z");
  assert.deepEqual(summary.uninstrumentedProviders, ["gemini-cli"]);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.needsAuthCount, 1);
  assert.equal(summary.connectedCount, 1);
  assert.deepEqual(
    summary.servers.map((server) => [server.name, server.status, server.statusLabel, server.members.length]),
    [
      ["Sentry", "failed", "Failed", 1],
      ["linear", "mixed", "Mixed", 2],
      ["context7", "connected", "Connected", 2],
      ["bare", "unknown", "Reported", 1]
    ]
  );
  const context7 = summary.servers.find((server) => server.name === "context7")!;
  assert.equal(context7.members[0]?.label, "Claude Code", "uses provider label instead of literal Main session");
  assert.equal(context7.members[0]?.updatedAt, "2026-12-20T10:00:00.000Z");
  assert.equal(context7.members[1]?.label, "Custom title");
  assert.equal(context7.members[1]?.updatedAt, "2026-12-20T10:05:00.000Z");
});

test("ChatMembersPanel renders Changes, PR cap + setup, Background tasks routing, static empty Artifacts, collapsed Attachments, and MCP summary", () => {
  const openedExternal: string[] = [];
  const openedMembers: string[] = [];
  const focusedMessages: string[] = [];
  const openedChanges: string[] = [];
  let refreshedPrs = 0;
  let openedPlugins = 0;
  let openedEnv = 0;
  const hostWindow = window as unknown as { consensus?: unknown };
  const prevBridge = hostWindow.consensus;
  hostWindow.consensus = {
    openExternal: (url: string) => { openedExternal.push(url); return Promise.resolve(); },
    listMachines: async () => ({ machines: [], status: [] }),
    getPlanUsage: async () => ({ local: [], machines: {} })
  };

  const participants: ChatParticipant[] = [
    participant("p-main", "main", "claude-code"),
    participant("p-sub", "sub", "codex-cli"),
    participant("p-agy", "agy", "gemini-cli")
  ];
  const latestChangesMessage: ChatMessage = {
    id: "m-old-changes",
    role: "participant",
    participantId: "p-sub",
    status: "done",
    content: "Done",
    createdAt: "2026-12-20T09:00:00.000Z",
    metadata: {
      fileChanges: {
        files: [
          { path: "/repo/src/a.ts", displayPath: "src/a.ts", status: "modified", additions: 10, deletions: 2 },
          { path: "/repo/src/b.ts", displayPath: "src/b.ts", status: "added", additions: 5, deletions: 0 }
        ]
      }
    }
  };
  const prResult: ListChatPullRequestsResult = {
    authState: "auth_required",
    repoUrl: "https://github.com/acme/app/pulls",
    multiRepo: false,
    items: Array.from({ length: 5 }, (_, index) => ({
      key: `github.com/acme/app#${index + 1}`,
      host: "github.com", owner: "acme", repo: "app", number: index + 1,
      url: `https://github.com/acme/app/pull/${index + 1}`,
      title: `PR title ${index + 1}`,
      state: index === 0 ? "unavailable" : "open",
      sources: ["chat"]
    }))
  };
  const bgMap = new Map<string, readonly ChatBackgroundTask[]>([
    ["p-sub", [{ label: "npm run test", startedAt: "2026-12-20T09:55:00.000Z" }]],
    ["p-main", [{ label: "vite dev", messageId: "m-vite" }, { label: "watch build" }]]
  ]);
  const files = Array.from({ length: 5 }, (_, index) => ({
    id: `att-${index}`, kind: "file" as const, filename: `file-${index}.txt`,
    mimeType: "text/plain", sizeBytes: 1024, createdAt: "2026-12-20T09:00:00.000Z"
  }));
  const conversation: Pick<Conversation, "metadata"> = {
    metadata: {
      mainSessionParticipantId: "p-main",
      agentToolSurfaceByParticipant: {
        "p-main": {
          source: "claude-code",
          updatedAt: "2026-12-20T10:00:00.000Z",
          moreServers: 1,
          mcpServers: [{ name: "sentry", status: "failed" }]
        }
      }
    }
  };

  const view = mount(
    <SubagentProvidersContext.Provider value={{
      agents: [], providers: [], hosts: [],
      update: async () => true, addMember: async () => true, openSetup: noop,
      openPlugins: () => { openedPlugins += 1; },
      openEnvironment: () => { openedEnv += 1; }
    }}>
      <FileChangesPanelContext.Provider value={{
        openFileChange: noop,
        openChangesReview: ({ messageId }) => openedChanges.push(messageId)
      }}>
        <ChatBackgroundTasksContext.Provider value={bgMap}>
          <ChatMembersPanel
            conversationId="chat-new-panel"
            conversation={conversation}
            participants={participants}
            mainSessionId="p-main"
            rows={{ current: [], previous: [] }}
            activity={sessionsMemberActivity([])}
            runIdsByParticipantId={new Map()}
            memberTitle={(id) => id === "p-sub" ? "Run checks" : "Agent"}
            onOpenMember={(id) => openedMembers.push(id)}
            onFocusMainMessage={(id) => focusedMessages.push(id)}
            latestChangesMessage={latestChangesMessage}
            pullRequests={{ result: prResult, refreshing: false, refresh: () => { refreshedPrs += 1; } }}
            artifacts={{ items: [] as ArtifactSummary[], onOpenArtifact: noop, onCreateArtifact: noop }}
            files={{ conversationId: "chat-new-panel", items: files }}
            onClose={noop}
          />
        </ChatBackgroundTasksContext.Provider>
      </FileChangesPanelContext.Provider>
    </SubagentProvidersContext.Provider>
  );

  try {
    const changesRow = view.host.querySelector("[data-testid=chat-side-changes-row]");
    assert.match(changesRow?.textContent ?? "", /2 files changed.*\+15.*−2/);
    click(changesRow);
    assert.deepEqual(openedChanges, ["m-old-changes"]);

    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-pr-row]").length, 4);
    click(view.host.querySelector("[data-testid=chat-side-prs-show-all]"));
    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-pr-row]").length, 5);
    click(view.host.querySelector("[data-testid=chat-side-pr-row]"));
    click(view.host.querySelector("[data-testid=chat-side-prs-open-github]"));
    assert.deepEqual(openedExternal, ["https://github.com/acme/app/pull/1", "https://github.com/acme/app/pulls"]);
    click(view.host.querySelector("[data-testid=chat-side-prs-setup-btn]"));
    click(view.host.querySelector("[data-testid=chat-side-prs-refresh]"));
    assert.equal(openedEnv, 1);
    assert.equal(refreshedPrs, 1);

    const bgRows = [...view.host.querySelectorAll("[data-testid=chat-side-background-row]")];
    assert.equal(bgRows.length, 3);
    assert.equal(bgRows[0]!.tagName, "BUTTON");
    assert.equal(bgRows[1]!.tagName, "DIV");
    assert.equal(bgRows[2]!.tagName, "BUTTON");
    let defaultPrevented = false;
    domAct(() => {
      const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
      bgRows[0]!.dispatchEvent(ev);
      defaultPrevented = ev.defaultPrevented;
    });
    assert.equal(defaultPrevented, true, "main-session background click calls preventDefault to preserve timeline focus");
    click(bgRows[2]);
    assert.deepEqual(focusedMessages, ["m-vite"]);
    assert.deepEqual(openedMembers, ["p-sub"]);

    assert.equal(view.host.querySelector("[data-testid=chat-artifacts-fold]")?.tagName, "DIV");
    assert.ok(view.host.querySelector("[data-testid=chat-side-artifacts-new]"));

    const filesFold = view.host.querySelector("[data-testid=chat-files-fold]");
    assert.equal(filesFold?.getAttribute("aria-expanded"), "false");
    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-file-row]").length, 0);
    click(filesFold);
    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-file-row]").length, 4);
    click(view.host.querySelector("[data-testid=chat-side-files-show-all]"));
    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-file-row]").length, 5);

    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-mcp-row]").length, 0);
    assert.match(view.host.querySelector("[data-testid=chat-side-mcp-status]")?.textContent ?? "", /1 failed/);
    click(view.host.querySelector("[data-testid=chat-side-mcp-plugins]"));
    assert.equal(openedPlugins, 1);
    click(view.host.querySelector("[data-testid=chat-mcp-fold]"));
    assert.equal(view.host.querySelector("[data-testid=chat-side-mcp-row]")?.getAttribute("data-mcp-status"), "failed");
    assert.match(view.host.querySelector("[data-testid=chat-side-mcp-uninstrumented]")?.textContent ?? "", /Antigravity.*Not reported by CLI/);
    assert.match(view.host.querySelector("[data-testid=chat-side-mcp-meta]")?.textContent ?? "", /\+1 more/);

    click(view.host.querySelector("[data-testid=chat-agents-fold]"));
    assert.equal(view.host.querySelector("[data-testid=chat-agents-fold]")?.getAttribute("aria-expanded"), "false");
    view.render(
      <ChatMembersPanel
        conversationId="chat-new-panel"
        rows={{ current: [], previous: [] }}
        subagents={{ add: { key: 1, forAccord: true } }}
        activity={sessionsMemberActivity([])}
        runIdsByParticipantId={new Map()}
        memberTitle={() => "Agent"}
        onOpenMember={noop}
        onClose={noop}
      />
    );
    assert.equal(view.host.querySelector("[data-testid=chat-agents-fold]")?.getAttribute("aria-expanded"), "true");
    click(view.host.querySelector("[data-testid=chat-agents-fold]"));
    assert.equal(view.host.querySelector("[data-testid=chat-agents-fold]")?.getAttribute("aria-expanded"), "false");
  } finally {
    view.done();
    hostWindow.consensus = prevBridge;
  }
});

test("SidePullRequestsSection hides Set up for gh_missing, surfaces partial error with items, SideChangesSection hides +0 -0, and SideBackgroundTasksSection skips empty lists", () => {
  const actionsValue = {
    agents: [], providers: [], hosts: [],
    update: async () => true, addMember: async () => true, openSetup: noop, openEnvironment: noop
  };
  const missingGh: ListChatPullRequestsResult = { items: [], authState: "gh_missing", multiRepo: false };
  const view = mount(
    <SubagentProvidersContext.Provider value={actionsValue}>
      <SidePullRequestsSection result={missingGh} refreshing={false} onRefresh={noop} fold={{ open: true, toggle: noop }} />
    </SubagentProvidersContext.Provider>
  );
  try {
    assert.ok(view.host.querySelector("[data-testid=chat-side-prs-setup]"));
    assert.equal(view.host.querySelector("[data-testid=chat-side-prs-setup-btn]"), null, "gh_missing does not link to Environment");

    const partialError: ListChatPullRequestsResult = {
      authState: "error",
      error: "Task server unavailable",
      multiRepo: false,
      items: [{
        key: "github.com/acme/app#4", host: "github.com", owner: "acme", repo: "app", number: 4,
        url: "https://github.com/acme/app/pull/4", title: "Existing PR", state: "open", sources: ["chat"]
      }]
    };
    view.render(
      <SubagentProvidersContext.Provider value={actionsValue}>
        <SidePullRequestsSection result={partialError} refreshing={false} onRefresh={noop} fold={{ open: true, toggle: noop }} />
      </SubagentProvidersContext.Provider>
    );
    assert.ok(view.host.querySelector("[data-testid=chat-side-prs-error]"), "error banner renders alongside surviving items");
    assert.equal(view.host.querySelectorAll("[data-testid=chat-side-pr-row]").length, 1);

    const binaryChange: ChatMessage = {
      id: "m-bin", role: "participant", participantId: "p-main", status: "done", content: "Moved binary",
      createdAt: "2026-12-20T09:00:00.000Z",
      metadata: { fileChanges: { files: [{ path: "/repo/logo.png", displayPath: "logo.png", status: "modified", additions: 0, deletions: 0 }] } }
    };
    view.render(
      <SideChangesSection message={binaryChange} participants={[participant("p-main", "main", "claude-code")]} fold={{ open: true, toggle: noop }} />
    );
    assert.doesNotMatch(view.host.querySelector("[data-testid=chat-side-changes-row]")?.textContent ?? "", /\+0|[-−]0/);

    view.render(
      <ChatBackgroundTasksContext.Provider value={new Map()}>
        <SideBackgroundTasksSection
          participants={[participant("p-sub", "sub", "codex-cli")]}
          memberTitle={undefined as unknown as (id: string) => string}
          onOpenMember={noop}
          fold={{ open: true, toggle: noop }}
        />
      </ChatBackgroundTasksContext.Provider>
    );
    assert.equal(view.host.querySelector("[data-testid=chat-side-background]"), null);
  } finally {
    view.done();
  }
});

test("pullRequestSideStatus maps pending checks only on open PRs, and focused PR card mirrors the row", async () => {
  const cases = [
    ["open", "pending", "In progress", "info"],
    ["open", "passing", "Open", "success"],
    ["open", "failing", "Open", "success"],
    ["merged", "pending", "Merged", "link"],
    ["closed", "pending", "Closed", "danger"],
    ["draft", "pending", "Draft", "muted"],
    ["unavailable", undefined, "Unavailable", "muted"]
  ] as const;
  for (const [state, checks, label, tone] of cases) {
    assert.deepEqual(pullRequestSideStatus({ state, checks }), { label, tone });
  }
  const items: ListChatPullRequestsResult["items"] = cases.map(([state, checks], i) => ({
    key: `github.com/acme/app#${i + 1}`, host: "github.com", owner: "acme", repo: "app", number: i + 1,
    url: `https://github.com/acme/app/pull/${i + 1}`, title: "Update panel", state, checks, sources: ["branch"],
    headBranch: "panel", baseBranch: "beta", author: "alice", bodyPreview: "Adds a summary."
  }));
  const view = mount(<SidePullRequestsSection result={{ items, authState: "ok", multiRepo: false }}
    refreshing={false} onRefresh={noop} fold={{ open: true, toggle: noop }} />);
  try {
    click(view.host.querySelector("[data-testid=chat-side-prs-show-all]"));
    const rows = view.host.querySelectorAll<HTMLButtonElement>("[data-testid=chat-side-pr-row]");
    assert.equal(rows.length, cases.length);
    await domAct(async () => {
      rows[0]!.focus();
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
    const card = document.querySelector("[data-testid=chat-side-pr-card]");
    const expected = pullRequestSideStatus(items[0]!).label;
    assert.ok(rows[0]!.textContent?.includes(expected));
    assert.ok(card?.querySelector("header")?.textContent?.includes(expected));
    assert.match(card?.querySelector("header")?.textContent ?? "", /acme\/app#1/);
    assert.equal(card?.querySelector("strong")?.textContent, items[0]!.title);
    assert.deepEqual([...card!.querySelectorAll("dd")].slice(0, 2).map((dd) => dd.textContent), ["panel → beta", "@alice"]);
    assert.equal(card?.querySelector("p")?.textContent, items[0]!.bodyPreview);
  } finally {
    view.done();
  }
});
