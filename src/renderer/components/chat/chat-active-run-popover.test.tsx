import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatParticipant } from "../../../shared/types";
import { ChatActiveRunPopover, ChatActiveRunRow } from "./chat-active-run-popover";
import { useWaitingTaskStops, WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import { ChatMemberWaitLabelsContext, RosterStatusIndicator } from "./chat-roster-status";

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
      statusLabel={stopping ? WAITING_TASK_STOPPING_LABEL : "Waiting for @beta"}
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
  const status = (labels: ReadonlyMap<string, string>, roster: "idle" | "running") => {
    const renderer = create(
      <ChatMemberWaitLabelsContext.Provider value={labels}>
        <RosterStatusIndicator status={roster} participantId="participant-1" />
      </ChatMemberWaitLabelsContext.Provider>
    );
    const text = JSON.stringify(renderer.toJSON());
    renderer.unmount();
    return text;
  };
  const waiting = new Map([["participant-1", "Waiting for @beta"]]);
  assert.match(status(waiting, "idle"), /Waiting for @beta/);
  assert.match(status(waiting, "idle"), /is-pending/);
  assert.doesNotMatch(status(waiting, "idle"), /Idle/);
  assert.match(status(new Map(), "idle"), /Idle/, "no wait: idle");
  assert.match(status(waiting, "running"), /Running/, "a turn it runs meanwhile is what it does");
});
