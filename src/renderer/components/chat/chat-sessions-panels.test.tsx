import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct, useState } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { latestTaskByMember, sessionsMemberActivity, sessionsMemberRows, sessionsMemberTitle } from "../../../shared/mainSessionView";
import { applySubagentProviderChange } from "../../../shared/subagentProviders";
import type { AgentHealth, CliProviderHost, SubagentProviderEntry } from "../../../shared/types";
import { ChatMembersPanel } from "./chat-members-panel";
import { ChatAgentCard, formatCompactDuration } from "./chat-agent-row";
import { memberEffortLabel, memberSupportsEffort, useMemberModelSummary } from "./use-member-model-summary";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import type { ChatParticipantRosterStatus } from "./chat-roster-status";
import { DREW, GERA, MAIN, PARTICIPANTS, TAYLOR, sessionsMessages } from "./chat-sessions-fixtures.test";
import { noop, click, textOf, byTestId, byTestIdInDom, mountDom, openProviders, STATUSES } from "./chat-sessions-panels.test-helpers";
import { SubagentProvidersContext } from "./subagent-providers-context";

test("provider rings follow the main session's machine and skip its inherited custom host", async () => {
  const host = window as unknown as { consensus: unknown };
  const bridge = host.consensus;
  const snapshot = { provider: "codex-cli", hasPlanLimits: true, observedAt: new Date().toISOString(), windows: [], facts: [] };
  host.consensus = {
    listMachines: async () => ({ machines: [{ id: "studio", name: "Studio", lastHello: {
      providers: [{ kind: "codex-cli", installed: true }, { kind: "claude-code", installed: true }]
    } }], status: [] }),
    getPlanUsage: async () => ({
      local: [{ ...snapshot, plan: "Laptop account" }],
      machines: { studio: { snapshots: [{ ...snapshot, plan: "Studio account" }] } }
    })
  };
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(<TooltipProvider><ChatMembersPanel rows={{ current: [], previous: [] }}
        subagents={{ main: { kind: "claude-code", hostId: "custom", homeMachineId: "studio" } }}
        activity={sessionsMemberActivity([])} runIdsByParticipantId={new Map()} memberTitle={() => ""} onOpenMember={noop} onClose={noop} /></TooltipProvider>);
    });
    const rows = renderer!.root.findAll(byTestId("chat-subagent"));
    const row = (kind: string) => rows.find((item) => item.props["data-provider-kind"] === kind)!;
    assert.equal(row("claude-code").findAll(byTestId("chat-plan-usage")).length, 0);
    act(() => row("codex-cli").find(byTestId("chat-plan-usage")).props.onClick());
    assert.match(textOf(row("codex-cli").find(byTestId("chat-plan-usage-detail"))), /Studio account/);
  } finally {
    act(() => renderer?.unmount());
    host.consensus = bridge;
  }
});

/** The Agents of a chat on Z.ai through a Claude Code that is not signed in itself. */
function SignedOutAgents(props: { defaults?: SubagentProviderEntry[]; entries?: SubagentProviderEntry[] }): JSX.Element {
  const [entries, setEntries] = useState(props.entries ?? []);
  const health = { kind: "claude-code", label: "Claude Code", installed: true, detection: "detected", runnable: "ready", authentication: "required" } as AgentHealth;
  const actions = {
    agents: [health], providers: [], hosts: [{ id: "zai", cli: "claude-code", hasApiKey: true, label: "Z.ai" } as CliProviderHost],
    update: async (change: Parameters<typeof applySubagentProviderChange>[1]) => { setEntries((current) => applySubagentProviderChange(current, change)); return true; },
    addMember: async () => true, openSetup: noop
  };
  return (
    <TooltipProvider><SubagentProvidersContext.Provider value={actions}>
      <ChatMembersPanel rows={{ current: [], previous: [] }} subagents={{ defaults: props.defaults, thread: { entries }, main: { kind: "claude-code", hostId: "zai" } }}
        activity={sessionsMemberActivity([])} runIdsByParticipantId={new Map()} memberTitle={() => ""} onOpenMember={noop} onClose={noop} />
    </SubagentProvidersContext.Provider></TooltipProvider>
  );
}

test("an agent whose model needs the CLI's own sign-in stays in the side panel, marked: Reset there makes it ready, a model from Settings is taken off in Settings", async () => {
  const sonnet = { kind: "claude-code" as const, model: "sonnet" };
  const press = async (element: HTMLElement | null | undefined): Promise<void> => {
    assert.ok(element);
    await domAct(async () => { element.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  const reset = (): HTMLButtonElement | undefined => [...document.querySelectorAll("button")].find((button) => button.textContent === "Reset");
  const note = (): string | null | undefined => byTestIdInDom("chat-subagent-sign-in-note")?.textContent;
  const oneStep: Array<string | null | undefined> = [];
  const chat = await mountDom(<SignedOutAgents entries={[sonnet]} />);
  try {
    assert.ok(byTestIdInDom("chat-subagent-needs-sign-in"), "listed and marked");
    assert.equal(byTestIdInDom("chat-subagent-add-member"), null, "no member can be added on it");
    await press(byTestIdInDom("chat-subagent-settings"));
    oneStep.push(note());
    assert.ok(oneStep[0], "its settings say why");
    await press(reset());
    assert.equal(byTestIdInDom("chat-subagent-needs-sign-in"), null, "ready again on the added provider");
    assert.ok(byTestIdInDom("chat-subagent-add-member"));
  } finally {
    await chat.done();
  }
  const settings = await mountDom(<SignedOutAgents defaults={[sonnet]} />);
  try {
    assert.ok(byTestIdInDom("chat-subagent-needs-sign-in"));
    await press(byTestIdInDom("chat-subagent-settings"));
    assert.equal(reset()?.disabled, true, "nothing of this chat's to take back");
    oneStep.push(note());
    assert.ok(oneStep[1]);
  } finally {
    await settings.done();
  }
  const both = await mountDom(<SignedOutAgents defaults={[sonnet]} entries={[{ ...sonnet, model: "haiku" }]} />);
  try {
    await press(byTestIdInDom("chat-subagent-settings"));
    assert.ok(note());
    assert.ok(!oneStep.includes(note()), "neither step alone is enough: the chat and Settings both name a model");
    await press(reset());
    assert.ok(byTestIdInDom("chat-subagent-needs-sign-in"), "Settings' model takes over");
  } finally {
    await both.done();
  }
});

test("the side panel lists every session but the main session as T3 Code does: glyph and state dot, task title, model name and time, Stop per row only", async () => {
  const messages = sessionsMessages();
  // drew runs on Claude Code's "opus": the row names the model as the CLI's list does.
  const drew = { ...DREW, kind: "claude-code" as const, model: "opus" };
  const participants = PARTICIPANTS.map((member) => member.id === DREW.id ? drew : member);
  const rows = sessionsMemberRows(participants, MAIN.id, STATUSES, latestTaskByMember(messages));
  const stopped: Array<readonly string[]> = [];
  const opened: string[] = [];
  const bridge = (window as unknown as { consensus: unknown }).consensus;
  resetMemberModelCatalogs();
  (window as unknown as { consensus: unknown }).consensus = new Proxy({}, {
    get: (_target, name) => name === "listProviderModels"
      ? async (kind: string) => kind === "claude-code"
        ? { models: [{ id: "opus", label: "Opus 5.5", recommended: true, source: "cli" }, { id: "haiku", label: "Haiku 5.5", source: "cli" }] }
        : undefined
      : String(name).startsWith("on") ? () => noop : async () => undefined
  });
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(
        <TooltipProvider>
          <ChatMembersPanel
            rows={rows}
            formerRows={[{ member: { id: "p-gone", handle: "gone", kind: "gemini-cli" }, title: "Old task", status: "done" }]}
            activity={sessionsMemberActivity(messages)}
            runIdsByParticipantId={new Map([[DREW.id, ["run-drew"]]])}
            memberTitle={(id) => sessionsMemberTitle(participants.find((member) => member.id === id), latestTaskByMember(messages).get(id)?.item)}
            onOpenMember={(id) => opened.push(id)}
            onStopRuns={(runIds) => stopped.push(runIds)}
            onClose={noop}
          />
        </TooltipProvider>
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const root = renderer!.root;
    const memberRows = () => root.findAll(byTestId("chat-members-row"));
    // Sessions are folded under their provider (variant B) until its row is opened.
    assert.equal(memberRows().length, 0, "folded under their providers");
    openProviders(root);
    assert.deepEqual(memberRows().map((row) => [row.props["data-participant-id"], row.props["data-member-status"]]), [[DREW.id, "running"], [TAYLOR.id, "waiting"]],
      "the main session is not listed; gera's task is done, so it waits under History");
    assert.equal(textOf(root.find(byTestId("chat-agents-fold"))), "Agents2");
    assert.equal(textOf(root.find(byTestId("chat-subagents-running"))), "1 running");
    assert.equal(textOf(root.find(byTestId("chat-subagents-waiting"))), "1 waiting");
    const drewRow = memberRows()[0]!;
    assert.equal(textOf(drewRow.find((node) => typeof node.props?.className === "string" && node.props.className === "chat-agent-title")), "Task for drew: fix the drew part", "named by its task");
    assert.doesNotMatch(textOf(drewRow), /Opus|opus|Claude Code/, "no model in a row (the User, 2026-11-22): its hover card names it");
    // The name its hover card gives the model: the CLI's list's, never the id.
    let probe: ReturnType<typeof create> | undefined;
    const ModelProbe = (): JSX.Element => <span>{useMemberModelSummary(drew, { machines: [], status: [] }).model}</span>;
    await act(async () => { probe = create(<ModelProbe />); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(textOf(probe!.root.find((node) => node.type === "span")), "Opus 5.5");
    act(() => probe!.unmount());
    assert.doesNotMatch(textOf(root), /@/, "no handles");
    assert.equal(drewRow.findAll((node) => node.props?.["data-provider-kind"] === "claude-code").length, 1, "its provider's glyph");
    assert.equal(drewRow.findAll((node) => typeof node.props?.className === "string" && node.props.className === "chat-agent-dot is-running").length, 1, "a dot for its state");
    assert.equal(drewRow.findAll(byTestId("chat-agent-time")).length, 1, "how long it runs");
    // No state in words in a row (the User, 2026-11-22): the dot says it, the card and the accessible name in words.
    const taylorRow = memberRows()[1]!;
    assert.doesNotMatch(textOf(taylorRow), /Waiting for you|Running|Done|Failed|Stopped/, "no state words in a row");
    assert.equal(taylorRow.findAll((node) => typeof node.props?.className === "string" && node.props.className === "chat-agent-dot is-waiting").length, 1, "its dot says it waits");
    assert.match(String(taylorRow.find((node) => node.type === "button" && node.props.className === "chat-agent-row-main").props["aria-label"]), /Waiting for you/, "said to a screen reader");
    assert.doesNotMatch(textOf(drewRow), /Running/, "a running row says so only by its dot");
    assert.doesNotMatch(textOf(taylorRow), /Antigravity/, "no model or CLI name in a row");
    assert.equal(memberRows()[1]!.findAll(byTestId("chat-members-row-stop")).length, 0, "nothing to stop for a session that runs nothing");
    assert.equal(root.findAll(byTestId("chat-members-stop-all")).length, 0, "no Stop all");
    assert.doesNotMatch(textOf(root), /Stop all/);

    act(() => drewRow.findAll(byTestId("chat-members-row-stop"))[0]!.props.onClick(click));
    assert.deepEqual(stopped, [["run-drew"]], "Stop stops that session only");

    act(() => drewRow.findAll((node) => node.type === "button" && node.props.className === "chat-agent-row-main")[0]!.props.onClick());
    assert.deepEqual(opened, [DREW.id], "a click opens its session");

    const history = root.find(byTestId("chat-members-history"));
    assert.equal(textOf(history), "History2", "ended and removed sessions folded in one group, with its count");
    act(() => history.findAll((node) => node.type === "button")[0]!.props.onClick());
    assert.deepEqual(memberRows().map((row) => row.props["data-participant-id"]), [DREW.id, TAYLOR.id, GERA.id, "p-gone"]);
    const geraRow = memberRows()[2]!;
    assert.equal(geraRow.props["data-member-status"], "done");
    assert.equal(geraRow.findAll((node) => typeof node.props?.className === "string" && node.props.className.startsWith("chat-agent-dot")).length, 0,
      "an ended session has no dot: its state no longer matters (its card still says it)");
    assert.equal(textOf(root.find(byTestId("chat-members-history-toggle"))), "History2", "the count stays visible when open");
    assert.match(textOf(root.find(byTestId("chat-members-removed"))), /^Removed from this thread/, "a session no longer in the chat, under its own label");
    const gone = memberRows().find((row) => row.props["data-participant-id"] === "p-gone")!;
    assert.match(textOf(gone), /Old task/);
    assert.equal(gone.findAll((node) => node.props?.["data-provider-kind"] === "gemini-cli").length, 1, "it keeps the glyph its task named");
    assert.equal(gone.findAll(byTestId("chat-members-row-stop")).length, 0, "read-only: no Stop");
    act(() => gone.findAll((node) => node.type === "button" && node.props.className === "chat-agent-row-main")[0]!.props.onClick());
    assert.deepEqual(opened, [DREW.id, "p-gone"], "its session opens");
    act(() => renderer!.unmount());
  } finally {
    (window as unknown as { consensus: unknown }).consensus = bridge;
    resetMemberModelCatalogs();
  }
});

test("every row has the same anatomy: a waiting one says how long it worked before it began to wait, an ended one its task's time", () => {
  const started = new Date(Date.now() - 5 * 60_000).toISOString();
  const waited = new Date(Date.now() - 3 * 60_000).toISOString();
  const rows = {
    current: [
      { participant: TAYLOR, status: "waiting" as const },
      { participant: DREW, status: "stopped" as const, task: { messageId: "m", batch: {} as never, item: {} as never } }
    ],
    previous: []
  };
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMembersPanel rows={rows} activity={{ runningSince: new Map([[TAYLOR.id, started]]), finishedAt: new Map() }} runIdsByParticipantId={new Map([[TAYLOR.id, ["run-taylor"]]])}
          onStopRuns={noop}
          memberTitle={(id) => id === TAYLOR.id ? "Ask about the DB" : "Restyle"} waitingSince={new Map([[TAYLOR.id, waited]])}
          taskDurationMs={() => 245_000} onOpenMember={noop} onClose={noop} />
      </TooltipProvider>
    );
  });
  openProviders(renderer!.root);
  const times = renderer!.root.findAll(byTestId("chat-agent-time")).map((node) => textOf(node));
  assert.deepEqual(times, ["2m", "4m"], "waiting: from its turn's start to when it began to wait; stopped: its task's time");
  assert.equal(renderer!.root.findAll(byTestId("chat-members-row-stop")).length, 0, "Stop only while it runs: not on one waiting for the User, though its run is live");
  act(() => renderer!.unmount());
});

test("an agent's hover card names its CLI, model and effort, its state and time, its background work and what it does now", () => {
  const card = (row: Parameters<typeof ChatAgentCard>[0]["row"], backgroundTasks = 0): string => {
    let renderer: ReturnType<typeof create> | undefined;
    act(() => { renderer = create(<ChatAgentCard row={row} detail="Claude Code, Opus 5.5, High" backgroundTasks={backgroundTasks} />); });
    const text = renderer!.root.children.map((child) => textOf(child as ReactTestInstance)).join("|");
    act(() => renderer!.unmount());
    return text;
  };
  const base = { id: "p-drew", mark: null, title: "Ход как в Claude Code", onOpen: noop };
  const running = card({ ...base, status: "running", since: new Date(Date.now() - 516_000).toISOString(), step: "npm run build" }, 2);
  assert.match(running, /^Ход как в Claude Code\|Claude Code, Opus 5\.5, High\|Running, 8m 3\ds, 2 background tasks\|npm run build$/);
  assert.equal(card({ ...base, status: "done", durationMs: 245_000, result: "Done: new chats open in General." }),
    "Ход как в Claude Code|Claude Code, Opus 5.5, High|Done, 4m 5s|Done: new chats open in General.");
  assert.equal(card({ ...base, status: "waiting" }), "Ход как в Claude Code|Claude Code, Opus 5.5, High|Waiting for you", "no time known: none");
  assert.equal(card({ ...base, status: "waiting", durationMs: 125_000 }), "Ход как в Claude Code|Claude Code, Opus 5.5, High|Waiting for you, 2m 5s", "how long it worked before");
  assert.equal(card({ ...base, status: "idle" }), "Ход как в Claude Code|Claude Code, Opus 5.5, High|", "nothing more for one that never had a task");
  assert.equal(formatCompactDuration(5_000), "5s");
  assert.equal(formatCompactDuration(516_000), "8m");
  assert.equal(formatCompactDuration(90 * 60_000), "1.5h");
  assert.equal(formatCompactDuration(12 * 3_600_000), "12h");
  // The edges between the units.
  assert.equal(formatCompactDuration(59_999), "59s");
  assert.equal(formatCompactDuration(60_000), "1m");
  assert.equal(formatCompactDuration(3_599_999), "59m");
  assert.equal(formatCompactDuration(3_600_000), "1h");
  assert.equal(formatCompactDuration(599 * 60_000), "9.9h");
  assert.equal(formatCompactDuration(600 * 60_000), "10h");
  assert.equal(formatCompactDuration(-1), "0s");
});

test("a row's effort is the composer chip's: its own when its model has it, else her config's for the model her config starts", () => {
  const efforts = [{ id: "low", label: "Low" }, { id: "high", label: "High" }, { id: "max", label: "Max" }];
  const catalog = { models: [
    { id: "opus", label: "Opus 5.5", recommended: true, source: "cli", supportedReasoningEfforts: efforts },
    { id: "haiku", label: "Haiku 5.5", source: "cli", supportedReasoningEfforts: [{ id: "low", label: "Low" }] }
  ] } as unknown as Parameters<typeof memberEffortLabel>[1];
  const claude = { kind: "claude-code" as const };
  assert.equal(memberEffortLabel({ ...claude, reasoningEffort: "high" }, catalog, undefined), "High", "its own");
  assert.equal(memberEffortLabel({ ...claude, model: "haiku", reasoningEffort: "high" }, catalog, undefined), undefined, "its model has no High");
  assert.equal(memberEffortLabel(claude, catalog, { reasoningEffort: "max" } as never), "Max", "her config's, for the default model");
  assert.equal(memberEffortLabel(claude, catalog, { model: "haiku", reasoningEffort: "max" } as never), undefined, "her config starts Haiku, which has no Max");
  assert.equal(memberEffortLabel({ ...claude, model: "opus" }, catalog, { reasoningEffort: "max" } as never), undefined, "a model of its own: her config's effort is not its");
  assert.equal(memberEffortLabel({ ...claude, hostId: "host-1" }, catalog, { reasoningEffort: "max" } as never), undefined, "an added provider: not her CLI's config");
  assert.equal(memberSupportsEffort(claude, catalog, undefined), true, "Claude exposes separate effort");
  assert.equal(memberSupportsEffort({ kind: "gemini-cli" }, undefined, undefined), false, "Antigravity folds effort into the model name");
  const noEfforts = { models: [{ id: "glm", label: "GLM", recommended: true, source: "cli", supportedReasoningEfforts: [] }] } as unknown as Parameters<typeof memberEffortLabel>[1];
  assert.equal(memberSupportsEffort({ ...claude, model: "glm" }, noEfforts, undefined), false, "its CLI's list says its model takes none");
});

test("with nobody running or waiting, the members panel lists every member as it is, no folded Previous", () => {
  const messages = sessionsMessages();
  const idle = new Map<string, ChatParticipantRosterStatus>([[DREW.id, "idle"], [GERA.id, "idle"], [TAYLOR.id, "idle"]]);
  // Every task answered: nobody works, nobody waits.
  const tasks = new Map([...latestTaskByMember(messages)].map(([id, task]) => [id, { ...task, item: { ...task.item, status: "answered" as const } }]));
  const rows = sessionsMemberRows(PARTICIPANTS, MAIN.id, idle, tasks);
  assert.deepEqual(rows.previous, []);
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMembersPanel rows={rows} activity={sessionsMemberActivity(messages)} runIdsByParticipantId={new Map()} memberTitle={() => "A task"} onOpenMember={noop} onClose={noop} />
      </TooltipProvider>
    );
  });
  const root = renderer!.root;
  assert.equal(root.findAll(byTestId("chat-members-previous")).length, 0);
  openProviders(root);
  assert.deepEqual(root.findAll(byTestId("chat-members-row")).map((row) => [row.props["data-participant-id"], row.props["data-member-status"]]),
    [[DREW.id, "done"], [GERA.id, "done"], [TAYLOR.id, "idle"]],
    "the finished ones listed under their providers, in the chat's order, with the one that never had a task");
  act(() => renderer!.unmount());
});
