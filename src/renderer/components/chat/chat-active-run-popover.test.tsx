import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation } from "../../../shared/types";
import { ChatActiveRunPopover, ChatActiveRunRow } from "./chat-active-run-popover";
import { useWaitingTaskStops, WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import { ChatMemberWaitLabelsContext, RosterStatusIndicator } from "./chat-roster-status";
import { appSentence, type AppText } from "../../lib/i18n";
import { ChatMembersWaitingForUserContext, runWaitsForUser, useChatWorkHeld } from "./use-chat-work-held";
import { activeRunSummaryForConversation } from "../../../shared/chatActiveRuns";

Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    clearTimeout: globalThis.clearTimeout,
    setTimeout: globalThis.setTimeout
  }
});
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: {
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
});

const PARTICIPANTS: ChatParticipant[] = [
  {
    id: "participant-1",
    handle: "alpha",
    roleConfigId: "software-engineer",
    kind: "codex-cli"
  },
  {
    id: "participant-2",
    handle: "beta",
    roleConfigId: "software-engineer",
    kind: "claude-code"
  }
];

test("active-run rows navigate to the clicked participant", () => {
  const selectedParticipantIds: string[] = [];
  const renderer = renderRows(PARTICIPANTS.map((participant) => (
    <ChatActiveRunRow
      key={participant.id}
      participant={participant}
      runIds={[`run-${participant.id}`]}
      status="running"
      renderParticipantAvatar={() => <span>avatar</span>}
      participantRoleLabel={() => "Software Engineer"}
      onSelectParticipant={(participantId) => selectedParticipantIds.push(participantId)}
    />
  )));

  const identities = renderer.root.findAllByProps({ className: "composer-active-run-row-main" });
  assert.equal(identities.length, 2);
  identities[1].props.onClick();

  assert.deepEqual(selectedParticipantIds, ["participant-2"]);
  renderer.unmount();
});

test("active-run stop is isolated from participant navigation", () => {
  const selectedParticipantIds: string[] = [];
  const stoppedRunIds: string[][] = [];
  const renderer = renderRows((
    <ChatActiveRunRow
      participant={PARTICIPANTS[0]}
      runIds={["run-1", "run-2"]}
      status="running"
      renderParticipantAvatar={() => <span>avatar</span>}
      participantRoleLabel={() => "Software Engineer"}
      onSelectParticipant={(participantId) => selectedParticipantIds.push(participantId)}
      onStopParticipantRuns={(runIds) => stoppedRunIds.push(runIds)}
    />
  ));

  const identity = renderer.root.findByProps({ className: "composer-active-run-row-main" });
  const stop = renderer.root.find((node) => node.type === "button" && node.props["data-testid"] === "composer-active-run-row-stop");
  stop.props.onClick({ defaultPrevented: false });

  assert.deepEqual(stoppedRunIds, [["run-1", "run-2"]]);
  assert.deepEqual(selectedParticipantIds, []);
  assert.equal(identity.findAll((node) => node.props["data-testid"] === "composer-active-run-row-stop").length, 0);
  renderer.unmount();
});

test("a waiting member whose Stop is on its way says so and has no Stop again", () => {
  const stopped: string[] = [];
  const row = (stopping: boolean) => (
    <ChatActiveRunRow
      participant={PARTICIPANTS[0]}
      runIds={[]}
      status="pending"
      statusLabel={stopping ? WAITING_TASK_STOPPING_LABEL : appSentence("Waiting for @beta")}
      stopping={stopping}
      renderParticipantAvatar={() => <span>avatar</span>}
      participantRoleLabel={() => "Software Engineer"}
      onStopWaiting={(participantId) => stopped.push(participantId)}
    />
  );
  const stops = (renderer: ReactTestRenderer) => renderer.root.findAll((node) => node.type === "button" && node.props["data-testid"] === "composer-active-run-row-stop");
  const waiting = renderRows(row(false));
  stops(waiting)[0]!.props.onClick({ defaultPrevented: false });
  assert.deepEqual(stopped, ["participant-1"]);
  waiting.unmount();
  const stopping = renderRows(row(true));
  assert.equal(stops(stopping).length, 0);
  assert.match(JSON.stringify(stopping.toJSON()), /Stopping…/);
  stopping.unmount();
});

test("the pill names the waiting members beside the active runs", () => {
  const label = (activeRunCount: number, waitingTaskCount: number) => {
    const renderer = renderRows(
      <ChatActiveRunPopover activeRunCount={activeRunCount} waitingTaskCount={waitingTaskCount} activeRunParticipantRows={[]}
        renderParticipantAvatar={() => null} participantRoleLabel={() => ""} onStopAllRuns={() => undefined} />
    );
    const text = renderer.root.find((node) => node.type === "button" && node.props.className === "composer-active-run-info").props["aria-label"] as string;
    renderer.unmount();
    return text;
  };
  assert.equal(label(2, 1), "2 active runs, 1 waiting. Show running members.");
  assert.equal(label(0, 2), "2 waiting. Show running members.");
  assert.equal(label(1, 0), "1 active run. Show running members.");
});

test("a Stop of a waiting member that failed says why and brings back that member's Stop only; one taken says Stopping… until it waits in no task", async () => {
  const errors: string[] = [];
  const calls: Array<{ participantId?: string }> = [];
  const failing = new Set(["participant-1"]);
  (globalThis.window as unknown as { consensus: unknown }).consensus = {
    stopWaitingTask: async (request: { participantId?: string }) => {
      calls.push(request);
      if (request.participantId && failing.has(request.participantId)) {
        throw new Error("Error invoking remote method 'chat:stop-waiting-task': Error: This task was given on another device, and the server cannot be reached to stop it.");
      }
    }
  };
  let hook: ReturnType<typeof useWaitingTaskStops> | undefined;
  const Probe = (props: { waits: Array<[string, string]> }) => {
    hook = useWaitingTaskStops("conversation-1", new Map(props.waits.map(([participantId, requestMessageId]) => [participantId, { requestMessageId }])), (message) => errors.push(message));
    return null;
  };
  let renderer: ReactTestRenderer | undefined;
  await act(async () => { renderer = create(<Probe waits={[["participant-1", "task-a"], ["participant-2", "task-b"]]} />); });

  // A member's Stop: every task it waits in, on the devices that wrote them.
  await act(async () => { hook!.stop({ participantId: "participant-1" }); });
  assert.deepEqual(calls.at(-1), { conversationId: "conversation-1", participantId: "participant-1" });
  assert.deepEqual(errors, ["This task was given on another device, and the server cannot be reached to stop it."]);
  assert.equal(hook!.stopping.has("participant-1"), false, "its Stop is back");

  // Stop all: member by member; the one that failed gets its Stop back, the other keeps Stopping….
  calls.length = 0;
  await act(async () => { hook!.stop({}); });
  assert.deepEqual(calls, [{ conversationId: "conversation-1", participantId: "participant-1" }, { conversationId: "conversation-1", participantId: "participant-2" }]);
  assert.deepEqual([...hook!.stopping], ["participant-2"]);
  assert.equal(errors.at(-1), "1 of 2 waiting members could not be stopped: This task was given on another device, and the server cannot be reached to stop it.");

  // Stop all stops every task it waits in: the next one it shows, while that
  // Stop is still on its way, says Stopping… too.
  await act(async () => { renderer!.update(<Probe waits={[["participant-1", "task-a"], ["participant-2", "task-c"]]} />); });
  assert.deepEqual([...hook!.stopping], ["participant-2"], "no Stop back on its next task");
  await act(async () => { renderer!.update(<Probe waits={[["participant-1", "task-a"]]} />); });
  assert.deepEqual([...hook!.stopping], [], "a member waiting in nothing forgets its Stop");

  // Its line's Stop is the member's too: while it still waits in another
  // task it says Stopping…, and once it waits in none its Stop is forgotten.
  failing.clear();
  await act(async () => { renderer!.update(<Probe waits={[["participant-1", "task-a"], ["participant-2", "task-d"]]} />); });
  await act(async () => { hook!.stop({ participantId: "participant-2" }); });
  assert.deepEqual([...hook!.stopping], ["participant-2"]);
  await act(async () => { renderer!.update(<Probe waits={[["participant-1", "task-a"], ["participant-2", "task-e"]]} />); });
  assert.deepEqual([...hook!.stopping], ["participant-2"], "still Stopping… while it waits in another task");
  await act(async () => { renderer!.update(<Probe waits={[["participant-1", "task-a"]]} />); });
  assert.deepEqual([...hook!.stopping], [], "not stuck on Stopping…");
  assert.equal(errors.length, 2);
  renderer!.unmount();
});

function renderRows(rows: React.ReactNode): ReactTestRenderer {
  return create(<TooltipProvider>{rows}</TooltipProvider>);
}

// The classic view's header of a member's message, and its roster row, said
// "Idle" while its task waited on a request it made (the User's QA,
// 2026-11-29): they say whom it waits for, as the composer's list does.
test("a member idle by its runs but waiting in its task reads the wait wherever its state is said", () => {
  const status = (labels: ReadonlyMap<string, AppText>, roster: "idle" | "running") => {
    const renderer = create(
      <ChatMemberWaitLabelsContext.Provider value={labels}>
        <RosterStatusIndicator status={roster} participantId="participant-1" />
      </ChatMemberWaitLabelsContext.Provider>
    );
    const text = JSON.stringify(renderer.toJSON());
    renderer.unmount();
    return text;
  };
  const waiting = new Map([["participant-1", appSentence("Waiting for @beta")]]);
  assert.match(status(waiting, "idle"), /Waiting for @beta/);
  assert.match(status(waiting, "idle"), /is-pending/);
  assert.doesNotMatch(status(waiting, "idle"), /Idle/);
  assert.match(status(new Map(), "idle"), /Idle/, "no wait: idle");
  assert.match(status(waiting, "running"), /Running/, "a turn it runs meanwhile is what it does");
});

// Work all held by the User's cards waits for her, not works (the User,
// 2026-12-03): the classic view's running pill says so without the spinner,
// and a held member's state says it wherever it is shown.
test("the running pill says Waiting for you without its spinner while every member at work waits for her answer", () => {
  const pill = (waitingForUser: boolean, waitingTaskCount = 0) => {
    const renderer = renderRows(
      <ChatActiveRunPopover activeRunCount={1} waitingForUser={waitingForUser} waitingTaskCount={waitingTaskCount} activeRunParticipantRows={[]}
        renderParticipantAvatar={() => null} participantRoleLabel={() => ""} onStopAllRuns={() => undefined} />
    );
    const info = renderer.root.find((node) => node.type === "button" && node.props.className === "composer-active-run-info");
    const stop = renderer.root.find((node) => node.props["data-testid"] === "composer-active-run-stop");
    const result = {
      text: JSON.stringify(info.findAll((node) => typeof node.type === "string").map((node) => node.children.filter((child) => typeof child === "string")).flat()),
      spinner: info.findAll((node) => typeof node.type === "string" && String(node.props.className ?? "").includes("aa-spinner")).length > 0,
      aria: info.props["aria-label"] as string,
      waiting: info.props["data-waiting"] as string | undefined,
      stop: stop.props.label as string
    };
    renderer.unmount();
    return result;
  };
  const held = pill(true);
  assert.match(held.text, /Waiting for you/);
  assert.equal(held.spinner, false, "no spinner: nothing works");
  assert.equal(held.aria, "1 active run, waiting for you. Show running members.");
  assert.equal(held.waiting, "true");
  assert.equal(held.stop, "Stop 1 active run", "its Stop still names the run");
  assert.match(pill(true, 2).text, /Waiting for you, 2 waiting/, "its waiting tasks are still counted");
  const working = pill(false);
  assert.match(working.text, /1 active run/);
  assert.equal(working.spinner, true);
  assert.equal(working.waiting, undefined);
});

test("the pill's list says a member held by her card waits for her, not running, and running again once she answers", () => {
  const row = { participant: PARTICIPANTS[0]!, runIds: ["run-alpha"], status: "running" as const };
  const status = (held: ReadonlyMap<string, string>) => {
    const renderer = renderRows(
      <ChatMembersWaitingForUserContext.Provider value={held}>
        <ChatActiveRunRow {...row} renderParticipantAvatar={() => null} participantRoleLabel={() => ""} onStopParticipantRuns={() => undefined} />
      </ChatMembersWaitingForUserContext.Provider>
    );
    const node = renderer.root.find((item) => typeof item.type === "string" && String(item.props.className ?? "").startsWith("chat-rt-status"));
    const result = { text: node.children.filter((child) => typeof child === "string").join(""), className: node.props.className as string };
    renderer.unmount();
    return result;
  };
  assert.deepEqual(status(new Map([[PARTICIPANTS[0]!.id, ""]])), { text: "Waiting for you", className: "chat-rt-status is-pending" });
  assert.deepEqual(status(new Map([[PARTICIPANTS[1]!.id, ""]])), { text: "Running", className: "chat-rt-status is-running" }, "another member held");
  assert.deepEqual(status(new Map()), { text: "Running", className: "chat-rt-status is-running" }, "she answered");
});

test("the chat's work counts as held only while every member at work waits for her card; Send and the pill read it", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 10, minute)).toISOString();
  const reply = (id: string, participantId: string, runId: string): ChatMessage => ({
    id, role: "participant", participantId, status: "pending", content: "", createdAt: at(1), metadata: { runId, turnStartedAt: at(1) }
  } as ChatMessage);
  const card = (participantId: string, runId: string): ChatAppToolApproval => ({
    id: `card-${participantId}`, status: "pending", toolName: "app_tool_permission", requesterParticipantId: participantId,
    resumeContext: { runId }, createdAt: at(2)
  } as ChatAppToolApproval);
  const chat = (messages: ChatMessage[], approvals: ChatAppToolApproval[]): Pick<Conversation, "metadata" | "messages"> => ({
    messages,
    metadata: { participants: PARTICIPANTS, activeRunIds: messages.map((message) => message.metadata!.runId!), pendingAppToolApprovals: approvals } as Conversation["metadata"]
  });
  const held = (conversation: Pick<Conversation, "metadata" | "messages">, sessionsHeld?: ReadonlyMap<string, string>) => {
    let result: ReturnType<typeof useChatWorkHeld> | undefined;
    function Probe(): null {
      result = useChatWorkHeld(conversation, sessionsHeld, activeRunSummaryForConversation(conversation));
      return null;
    }
    const renderer = create(<Probe />);
    renderer.unmount();
    return { all: result!.all, members: [...result!.members.keys()], since: result!.members };
  };
  const alpha = reply("r-alpha", "participant-1", "run-alpha");
  const beta = reply("r-beta", "participant-2", "run-beta");
  const pick = (result: ReturnType<typeof held>) => ({ all: result.all, members: result.members });
  assert.deepEqual(pick(held(chat([alpha], [card("participant-1", "run-alpha")]))), { all: true, members: ["participant-1"] }, "its only member waits for her");
  assert.equal(held(chat([alpha], [card("participant-1", "run-alpha")])).since.get("participant-1"), at(2), "since its card");
  assert.deepEqual(pick(held(chat([alpha], []))), { all: false, members: [] }, "no card: it works");
  assert.deepEqual(pick(held(chat([alpha, beta], [card("participant-1", "run-alpha")]))), { all: false, members: ["participant-1"] },
    "another member works on: the chat works, the held one still waits");
  assert.deepEqual(held(chat([alpha], [card("participant-1", "run-alpha")]), new Map([["participant-2", at(3)]])).members, ["participant-2"],
    "the sessions view's own held members are used as they are");
  // A new run of its, no reply made yet: its choice from the turn before
  // began the wait before the run's first step, so the run's row works.
  const choice = { ...alpha, id: "r-choice", status: "done", metadata: { runId: "run-old", pendingChoice: { status: "pending" } } } as ChatMessage;
  const newRun = { ...chat([choice], []), metadata: { participants: PARTICIPANTS, activeRunIds: ["run-new"], activeRunParticipantIdsByRunId: { "run-new": "participant-1" } } as unknown as Conversation["metadata"] };
  assert.equal(runWaitsForUser(held(newRun).since, "participant-1", at(5)), false, "a new run with no reply yet works");
  assert.equal(runWaitsForUser(held(chat([alpha], [card("participant-1", "run-alpha")])).since, "participant-1", at(1)), true, "a card raised in the run holds it");
  // The rows read it from a context, past their memo: while the same members
  // wait, a new update of the chat keeps the same set.
  const seen: Array<ReadonlyMap<string, string>> = [];
  function Rerender(props: { conversation: Pick<Conversation, "metadata" | "messages"> }): null {
    seen.push(useChatWorkHeld(props.conversation, undefined, activeRunSummaryForConversation(props.conversation)).members);
    return null;
  }
  const first = chat([{ ...alpha, content: "a" }], [card("participant-1", "run-alpha")]);
  const renderer = create(<Rerender conversation={first} />);
  renderer.update(<Rerender conversation={chat([{ ...alpha, content: "ab" }], [card("participant-1", "run-alpha")])} />);
  renderer.update(<Rerender conversation={chat([{ ...alpha, content: "abc" }], [])} />);
  renderer.unmount();
  assert.equal(seen[0], seen[1], "same members waiting: same set");
  assert.notEqual(seen[1], seen[2], "her answer: a new set");
  assert.deepEqual([...seen[2]], []);
});
