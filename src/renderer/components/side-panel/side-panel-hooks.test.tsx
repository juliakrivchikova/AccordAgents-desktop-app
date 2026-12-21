import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { TasksUpdatedEvent } from "../../../shared/tasks";
import type { ChatMessage, Conversation, ListChatPullRequestsResult } from "../../../shared/types";
import { ChatSidePanel } from "../chat/chat-side-panel";
import { useAgentsFold } from "../tasks/side-panel-folds";
import { useSideLatestChanges } from "./use-side-latest-changes";
import { advanceMessagePrBaseline, buildMessagePrBaseline, useSidePullRequests, type SidePullRequestsState } from "./use-side-pull-requests";

const noop = (): void => undefined;

function mount(element: JSX.Element, strict = false): { host: HTMLDivElement; render: (next: JSX.Element) => void; done: () => void } {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const wrap = (inner: JSX.Element): JSX.Element => strict ? <StrictMode><TooltipProvider>{inner}</TooltipProvider></StrictMode> : <TooltipProvider>{inner}</TooltipProvider>;
  const render = (next: JSX.Element): void => domAct(() => root.render(wrap(next)));
  render(element);
  return { host, render, done: () => { domAct(() => root.unmount()); host.remove(); } };
}

test("useAgentsFold keeps explicit user preference when tasks arrive", () => {
  localStorage.clear();
  let state: { open: boolean; toggle: () => void } | undefined;
  const Probe = ({ hasTasks }: { hasTasks: boolean }): null => { state = useAgentsFold("chat-sticky-fold", hasTasks); return null; };
  const view = mount(<Probe hasTasks={false} />);
  try {
    assert.equal(state?.open, true);
    domAct(() => state!.toggle());
    assert.equal(state?.open, false);
    domAct(() => state!.toggle());
    assert.equal(state?.open, true);
    view.render(<Probe hasTasks />);
    assert.equal(state?.open, true);
  } finally {
    view.done();
    localStorage.clear();
  }
});

test("useSideLatestChanges confirms whole-chat latest change even when an older search-jump change is already loaded", async () => {
  const older: ChatMessage = {
    id: "m-5", role: "participant", participantId: "p-1", status: "done", content: "old", createdAt: "2026-12-20T09:05:00.000Z",
    metadata: { fileChanges: { files: [{ path: "/repo/old.ts", displayPath: "old.ts", status: "modified", additions: 1, deletions: 0 }] } }
  };
  const newerOffPage: ChatMessage = {
    id: "m-125", role: "participant", participantId: "p-1", status: "done", content: "new", createdAt: "2026-12-20T09:50:00.000Z",
    metadata: { fileChanges: { files: [{ path: "/repo/new.ts", displayPath: "new.ts", status: "modified", additions: 5, deletions: 1 }] } }
  };
  const hostWindow = window as unknown as { consensus?: unknown };
  const prevBridge = hostWindow.consensus;
  let lookups = 0;
  hostWindow.consensus = { findLatestFileChangesMessage: async () => { lookups += 1; return newerOffPage; } };
  let latest: ChatMessage | undefined;
  const Probe = (): null => { latest = useSideLatestChanges("c-gap", [older], true); return null; };
  const view = mount(<Probe />);
  try {
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(lookups, 1);
    assert.equal(latest?.id, "m-125");
  } finally {
    view.done();
    hostWindow.consensus = prevBridge;
  }
});

test("ChatSidePanel keeps open off-page review across newer changes and resolves persisted cloud changesOf without calling readFilePreview", async () => {
  let readPreviewCalls = 0;
  let resolveList!: (page: { messages: ChatMessage[] }) => void;
  const hostWindow = window as unknown as { consensus?: unknown };
  const prevBridge = hostWindow.consensus;
  hostWindow.consensus = {
    readFilePreview: async () => { readPreviewCalls += 1; return { kind: "text", text: "local" }; },
    listConversationMessages: () => new Promise((resolve) => { resolveList = resolve; })
  };

  const cloudReply: ChatMessage = {
    id: "m-cloud-change", role: "participant", participantId: "p-cloud", status: "done", content: "Cloud patch", createdAt: "2026-12-20T09:00:00.000Z",
    metadata: { fileChanges: { machine: { id: "aws-worker-1" }, files: [{ path: "/workspace/src/cloud.ts", displayPath: "src/cloud.ts", status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1 @@\n-old\n+new\n" }] } }
  };
  const newerReply: ChatMessage = {
    id: "m-newer", role: "participant", participantId: "p-cloud", status: "done", content: "Newer", createdAt: "2026-12-20T09:10:00.000Z",
    metadata: { fileChanges: { files: [{ path: "/workspace/src/other.ts", displayPath: "src/other.ts", status: "added", additions: 4, deletions: 0 }] } }
  };
  const conversation = {
    id: "chat-cloud-restore", kind: "chat", messages: [],
    metadata: { participants: [{ id: "p-cloud", handle: "cloud", roleConfigId: "role-1", kind: "claude-code", cloudRun: { provider: "aws" } }] }
  } as unknown as Conversation;
  const artifactsBase = {
    artifacts: [], loading: false, panelOpen: true,
    closePanel: noop, openFile: noop, openChanges: noop, openAttachment: noop,
    openProjectFiles: noop, beginFileOpen: noop, selectArtifact: noop
  };
  const view = mount(
    <ChatSidePanel
      conversation={conversation}
      settings={{} as never}
      artifacts={{ ...artifactsBase, fileTarget: { kind: "file", path: "/workspace/src/cloud.ts", changesOf: "m-cloud-change" } } as never}
      openFileOutside={noop}
    />
  );
  try {
    assert.equal(readPreviewCalls, 0);
    assert.equal(view.host.querySelector("[data-testid=file-panel-unresolved-changes]")?.getAttribute("data-state"), "loading");
    await domAct(async () => { resolveList({ messages: [cloudReply] }); await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(readPreviewCalls, 0);
    assert.match(view.host.textContent ?? "", /cloud\.ts/);

    const reviewTarget = { ...artifactsBase, fileTarget: { kind: "changes", messageId: "m-cloud-change" } } as never;
    view.render(<ChatSidePanel conversation={conversation} settings={{} as never} artifacts={reviewTarget} resolvedChangesMessage={newerReply} openFileOutside={noop} />);
    assert.equal(view.host.querySelector("[data-testid=file-panel-unresolved-changes]"), null);
    assert.match(view.host.textContent ?? "", /cloud\.ts/);

    hostWindow.consensus = {
      readFilePreview: async () => { readPreviewCalls += 1; return { kind: "text", text: "local" }; },
      listConversationMessages: async () => ({ messages: [] })
    };
    const missingTarget = { ...artifactsBase, fileTarget: { kind: "file", path: "/workspace/src/gone.ts", changesOf: "m-missing" } } as never;
    view.render(<ChatSidePanel conversation={conversation} settings={{} as never} artifacts={missingTarget} openFileOutside={noop} />);
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(readPreviewCalls, 0);
    assert.equal(view.host.querySelector("[data-testid=file-panel-unresolved-changes]")?.getAttribute("data-state"), "missing");
  } finally {
    view.done();
    hostWindow.consensus = prevBridge;
  }
});

test("useSidePullRequests handles StrictMode updates, search-jump gaps, overlapping forced refresh + tasks, checkout mismatch errors, and IPC rejections", async () => {
  const earlyUserPr = { id: "u-0", role: "user", status: "done", content: "early https://github.com/a/b/pull/98", createdAt: "2026-12-20T08:00:00.000Z" } as ChatMessage;
  const middleUserPr = { id: "u-mid", role: "user", status: "done", content: "mid https://github.com/a/b/pull/99", createdAt: "2026-12-20T08:30:00.000Z" } as ChatMessage;
  const userMsg = (content: string) => ({ id: "u-1", role: "user", status: "done", content, createdAt: "2026-12-20T09:30:00.000Z" } as ChatMessage);
  const newerDone = { id: "m-2", role: "participant", status: "done", content: "hi", createdAt: "2026-12-20T10:00:00.000Z" } as ChatMessage;
  const baseline = buildMessagePrBaseline([userMsg("plain"), newerDone]);
  assert.equal(advanceMessagePrBaseline(baseline, [earlyUserPr, userMsg("plain"), newerDone]), false, "prepended early user PR ignored");
  assert.equal(advanceMessagePrBaseline(baseline, [earlyUserPr, middleUserPr, userMsg("plain"), newerDone]), false, "second middle-gap search jump also ignored");
  assert.equal(advanceMessagePrBaseline(baseline, [earlyUserPr, middleUserPr, userMsg("https://github.com/a/b/pull/2"), newerDone]), true, "edited user PR rescans");

  const calls: Array<{ conversationId: string; refresh?: boolean }> = [];
  let taskListener: ((event: TasksUpdatedEvent) => void) | undefined;
  const queue: Array<(req: { conversationId: string; refresh?: boolean }) => Promise<ListChatPullRequestsResult>> = [];
  const branchItem = {
    key: "github.com/a/b#1", host: "github.com", owner: "a", repo: "b", number: 1,
    url: "https://github.com/a/b/pull/1", title: "Branch PR 1", state: "open" as const, sources: ["branch" as const]
  };
  const chatItem = {
    key: "github.com/a/b#2", host: "github.com", owner: "a", repo: "b", number: 2,
    url: "https://github.com/a/b/pull/2", title: "Chat PR 2", state: "open" as const, sources: ["branch" as const, "chat" as const]
  };
  const hostWindow = window as unknown as { consensus?: unknown };
  const prevBridge = hostWindow.consensus;
  hostWindow.consensus = {
    onTasksUpdated: (listener: (event: TasksUpdatedEvent) => void) => { taskListener = listener; return noop; },
    listChatPullRequests: async (req: { conversationId: string; refresh?: boolean }) => {
      calls.push(req);
      const next = queue.shift();
      if (next) return next(req);
      return { items: [branchItem, chatItem], checkoutKey: "github.com/a/b#beta", authState: "ok", multiRepo: false };
    }
  };
  let last: SidePullRequestsState | undefined;
  let bumpSibling!: () => void;
  const Probe = (props: Parameters<typeof useSidePullRequests>[0]): null => {
    const [, setTick] = useState(0);
    bumpSibling = () => setTick((t) => t + 1);
    last = useSidePullRequests(props);
    return null;
  };
  const initialMsgs = [userMsg("plain"), newerDone];
  // Mount under React 18 StrictMode with a concurrent sibling state update settling alongside the initial PR load!
  let resolveInitial!: (value: ListChatPullRequestsResult) => void;
  queue.push(() => new Promise((resolve) => { resolveInitial = resolve; }));
  const view = mount(
    <Probe conversationId="c-1" enabled activeRunIds={["r-1"]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch={undefined} />,
    true
  );
  try {
    await domAct(async () => {
      bumpSibling();
      resolveInitial({ items: [branchItem, chatItem], checkoutKey: "github.com/a/b#beta", authState: "ok", multiRepo: false });
      await new Promise((r) => setTimeout(r, 0));
    });
    assert.equal(last?.result?.items.length, 2, "StrictMode concurrent update never discards PR response");

    // Initial undefined -> "beta" baseline does NOT force refresh=true.
    const callsBeforeBaseline = calls.length;
    view.render(<Probe conversationId="c-1" enabled activeRunIds={["r-1"]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="beta" />);
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(calls.length, callsBeforeBaseline);

    // Turn finishes during manual Refresh + task update arrives mid-flight: task update drains after the newer forced request settles!
    let finishManual!: (v: ListChatPullRequestsResult) => void;
    let finishTurn!: (v: ListChatPullRequestsResult) => void;
    queue.push(() => new Promise((r) => { finishManual = r; }));
    queue.push(() => new Promise((r) => { finishTurn = r; }));
    domAct(() => last!.refresh());
    view.render(<Probe conversationId="c-1" enabled activeRunIds={[]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="beta" />);
    domAct(() => { window.dispatchEvent(new Event("focus")); taskListener?.({ head: 5 }); });
    const countBeforeSettle = calls.length;
    await domAct(async () => {
      finishManual({ items: [branchItem], checkoutKey: "github.com/a/b#beta", authState: "ok", multiRepo: false });
      await new Promise((r) => setTimeout(r, 0));
    });
    assert.equal(calls.length, countBeforeSettle, "stale manual completion does not clear or fire queued mutation");
    await domAct(async () => {
      finishTurn({ items: [branchItem, chatItem], checkoutKey: "github.com/a/b#beta", authState: "ok", multiRepo: false });
      await new Promise((r) => setTimeout(r, 0));
    });
    assert.equal(calls.length, countBeforeSettle + 1, "queued task update drains after newest forced request settles");
    assert.equal(calls[calls.length - 1]?.refresh, false);

    // Same-checkout empty error keeps both rows; different checkoutKey drops stale branch-only row while keeping chat-linked row!
    queue.push(async () => ({ items: [], checkoutKey: "github.com/a/b#beta", authState: "error", error: "502", multiRepo: false }));
    domAct(() => last!.refresh());
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(last?.result?.items.length, 2);

    queue.push(async () => ({ items: [], checkoutKey: "github.com/a/b#feature-two", authState: "error", error: "502", multiRepo: false }));
    domAct(() => last!.refresh());
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(last?.result?.items.map((item) => [item.number, item.sources]), [[2, ["chat"]]], "external branch change drops branch-only PR and strips branch source");

    // Rejected IPC preserves current rows with error state.
    queue.push(async () => { throw new Error("IPC rejected"); });
    domAct(() => last!.refresh());
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(last?.result?.authState, "error");
    assert.equal(last?.result?.items.length, 1);

    // Passive focus arriving during an automatic forced refresh (e.g. turn finish) queues one follow-up rescan!
    let finishAuto!: (v: ListChatPullRequestsResult) => void;
    queue.push(() => new Promise((r) => { finishAuto = r; }));
    view.render(<Probe conversationId="c-1" enabled activeRunIds={["r-auto"]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="beta" />);
    view.render(<Probe conversationId="c-1" enabled activeRunIds={[]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="beta" />);
    const countDuringAuto = calls.length;
    domAct(() => { window.dispatchEvent(new Event("focus")); });
    assert.equal(calls.length, countDuringAuto);
    await domAct(async () => {
      finishAuto({ items: [chatItem], checkoutKey: "github.com/a/b#beta", authState: "ok", multiRepo: false });
      await new Promise((r) => setTimeout(r, 0));
    });
    assert.equal(calls.length, countDuringAuto + 1, "focus during automatic forced refresh drains once it settles");
    assert.equal(calls[calls.length - 1]?.refresh, false);

    // Detached HEAD ("beta" -> "") increments call count with refresh=true.
    const callsBeforeDetach = calls.length;
    view.render(<Probe conversationId="c-1" enabled activeRunIds={["r-2"]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="" />);
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(calls.length, callsBeforeDetach + 1);
    assert.deepEqual(calls[calls.length - 1], { conversationId: "c-1", refresh: true });

    // Hidden turn finish forces refresh=true when returning (verifying call count increment!).
    view.render(<Probe conversationId="c-1" enabled={false} activeRunIds={["r-2"]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="" />);
    view.render(<Probe conversationId="c-1" enabled={false} activeRunIds={[]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="" />);
    const callsBeforeReturn = calls.length;
    view.render(<Probe conversationId="c-1" enabled activeRunIds={[]} messages={initialMsgs} repoPath="/repo" mainSessionLocal currentBranch="" />);
    await domAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(calls.length, callsBeforeReturn + 1);
    assert.deepEqual(calls[calls.length - 1], { conversationId: "c-1", refresh: true });
  } finally {
    view.done();
    hostWindow.consensus = prevBridge;
  }
});
