import assert from "node:assert/strict";
import test from "node:test";

import {
  FORK_FROM_HERE_COMPACTED,
  FORK_FROM_HERE_OUTDATED_MACHINE,
  forkFromMessagePoint,
  forkFromMessageRefusal,
  forkToNewChatLocalProviders,
  forkToNewChatReasonFromOffer,
  forkToNewChatReasonInChat,
  forkToNewChatSupportFromHello,
  forkToNewChatUnavailableReason,
  type ForkReplyView,
  type ForkToNewChatOffer
} from "./forkToNewChat";
import type { AgentHealth, ChatParticipant, ChatProviderKind, CliProviderHost, ProviderSettings } from "./types";

const ready = (kind: AgentHealth["kind"], state: Partial<AgentHealth> = {}): AgentHealth =>
  ({ kind, label: kind, installed: true, detection: "detected", runnable: "ready", authentication: "ready", ...state });
const READY = [ready("claude-code"), ready("codex-cli"), ready("gemini-cli"), ready("grok-cli")];
const host = (id: string, label: string, hasApiKey: boolean): CliProviderHost =>
  ({ id, label, cli: "claude-code", vendor: "zai", baseUrl: "https://example.test", hasApiKey, updatedAt: "2026-12-01T00:00:00.000Z" });

/** A computer: its CLIs, its Settings, and the last hello of each machine it knows. */
interface Computer {
  agents: AgentHealth[];
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>;
  hosts: CliProviderHost[];
  hellos: Record<string, Parameters<typeof forkToNewChatSupportFromHello>[0]>;
}
const COMPUTER: Computer = {
  agents: READY, providers: [], hosts: [host("zai", "Z.ai GLM", true)],
  hellos: { "m-new": { forkToNewChatSupported: true, antigravityForkSupported: true }, "m-no-antigravity": { forkToNewChatSupported: true }, "m-old": {} }
};

const supportOn = (computer: Computer) => (machineId: string, kind?: ChatProviderKind) => forkToNewChatSupportFromHello(computer.hellos[machineId], kind);
/** What the computer tells the phone about itself. */
function offerOf(computer: Computer): Pick<ForkToNewChatOffer, "judged" | "localProviders" | "machines" | "antigravityMachines"> {
  const machines = (kind?: ChatProviderKind) => Object.fromEntries(Object.keys(computer.hellos).map((id) => [id, supportOn(computer)(id, kind)]));
  return { ...forkToNewChatLocalProviders(computer.agents, computer.providers, computer.hosts), machines: machines(), antigravityMachines: machines("gemini-cli") };
}

const member = (patch: Partial<ChatParticipant>): ChatParticipant => ({ id: "p-drew", handle: "drew", roleConfigId: "software-engineer", kind: "claude-code", ...patch });
const reply = (id: string, metadata: object = {}): ForkReplyView => ({ id, role: "participant", participantId: "p-drew", status: "done", createdAt: "2026-12-01T10:00:00.000Z", metadata });

test("why a member cannot be forked to a new chat: the same reason on the computer and on the phone", () => {
  const cases: Array<[what: string, member: Partial<ChatParticipant>, canFork: boolean, other?: { computer?: Partial<Computer>; neverRan?: boolean }]> = [
    ["Claude Code", {}, true],
    ["Codex", { kind: "codex-cli" }, true],
    ["Antigravity", { kind: "gemini-cli" }, true],
    ["an added provider with its key", { hostId: "zai" }, true],
    ["Grok", { kind: "grok-cli" }, false],
    ["Antigravity on a Gemini API key", { kind: "gemini-cli", hostId: "gemini-key" }, false],
    ["it waits for its cloud machine", { cloudRun: {} as ChatParticipant["cloudRun"] }, false],
    ["it was set to run in the cloud before machines existed", { remoteExecution: "remote" }, false],
    ["it never ran", {}, false, { neverRan: true }],
    ["it never ran on its machine", { homeMachineId: "m-new" }, false, { neverRan: true }],
    ["its added provider was removed", { hostId: "gone" }, false],
    ["its added provider was removed and nothing is detected yet", { hostId: "gone" }, false, { computer: { agents: [] } }],
    ["its added provider has no key", { hostId: "zai" }, false, { computer: { hosts: [host("zai", "Z.ai GLM", false)] } }],
    ["on a machine", { homeMachineId: "m-new" }, true],
    ["on a machine, whatever the CLI here", { homeMachineId: "m-new" }, true, { computer: { agents: [ready("claude-code", { authentication: "required" })] } }],
    ["on a machine from before forks", { homeMachineId: "m-old" }, false],
    ["on a machine not seen yet", { homeMachineId: "m-unseen" }, false],
    ["on a machine, through an added provider", { homeMachineId: "m-new", hostId: "zai" }, false],
    ["Antigravity on a machine", { kind: "gemini-cli", homeMachineId: "m-new" }, true],
    ["Antigravity on a machine that forks only the others", { kind: "gemini-cli", homeMachineId: "m-no-antigravity" }, false],
    ["its CLI is signed out here", {}, false, { computer: { agents: [ready("claude-code", { authentication: "required" })] } }],
    ["its CLI is not here", { kind: "codex-cli" }, false, { computer: { agents: [ready("codex-cli", { detection: "not-detected" })] } }],
    ["its CLI fails to run", {}, false, { computer: { agents: [ready("claude-code", { runnable: "failed" })] } }],
    ["its CLI could not be checked", {}, false, { computer: { agents: [ready("claude-code", { detection: "unknown" })] } }],
    ["its CLI is still being checked", {}, false, { computer: { agents: [ready("codex-cli")] } }],
    ["its CLI is turned off in Settings", { kind: "codex-cli" }, false, { computer: { providers: [{ kind: "codex-cli", enabled: false }] } }],
    ["nothing is detected yet, so nobody is refused for a CLI", {}, true, { computer: { agents: [] } }]
  ];
  for (const [what, patch, canFork, { computer: changed, neverRan = false } = {}] of cases) {
    const participant = member(patch);
    const computer = { ...COMPUTER, ...changed };
    const conversation = neverRan ? {} : { metadata: { participantSessions: [{ participantId: participant.id, sessionId: "s-1" }] }, messages: [reply("r-1")] };
    const reason = forkToNewChatReasonInChat({ participant, conversation, agents: computer.agents, providers: computer.providers, hosts: computer.hosts, machineSupport: supportOn(computer) });
    assert.equal(reason === undefined, canFork, `${what}: on the computer`);
    assert.equal(forkToNewChatReasonFromOffer({ running: participant, answered: !neverRan, offer: offerOf(computer) }), reason, `${what}: on the phone`);
  }
});

test("a computer from before Antigravity's forks: the phone says which of the two has to be updated", () => {
  const { antigravityMachines: _notToldYet, localProviders, ...rest } = offerOf(COMPUTER);
  const offer = { ...rest, localProviders: localProviders.filter(({ kind }) => kind !== "gemini-cli") };
  const reasonFor = (patch: Partial<ChatParticipant>) => forkToNewChatReasonFromOffer({ running: member(patch), answered: true, offer });
  const onMachine = (homeMachineId: string, machineSupport: "outdated" | "unknown") => forkToNewChatUnavailableReason({ participant: member({ kind: "gemini-cli", homeMachineId }), hasSession: true, machineSupport });
  const [here, onNew, onUnseen] = [reasonFor({ kind: "gemini-cli" }), reasonFor({ kind: "gemini-cli", homeMachineId: "m-new" }), reasonFor({ kind: "gemini-cli", homeMachineId: "m-unseen" })];
  assert.deepEqual([onNew, onUnseen], [onMachine("m-new", "outdated"), onMachine("m-unseen", "unknown")]);
  assert.equal(new Set([undefined, here, onNew, onUnseen]).size, 4, "each has another thing to do");
  assert.equal(reasonFor({}), undefined);
});

test("why a member cannot be forked from one message: its machine would copy past it, or Claude Code compacted the session after it", () => {
  const compaction: ForkReplyView = { id: "line", role: "system", metadata: { compaction: { outcome: "completed", participantId: "p-drew" } } };
  const messages = [reply("first", { workedMs: 1_000 }), compaction, reply("last", { workedMs: 1_000 })];
  const cases: Array<[what: string, from: string, member: Partial<ChatParticipant>, reason: string | undefined]> = [
    ["compacted after it", "first", {}, FORK_FROM_HERE_COMPACTED],
    ["Codex copies through a compaction", "first", { kind: "codex-cli" }, undefined],
    ["at the newest turn the whole session is copied", "last", {}, undefined],
    ["on a machine that cuts exactly", "last", { homeMachineId: "m-exact" }, undefined],
    ["on a machine from before", "last", { homeMachineId: "m-old" }, FORK_FROM_HERE_OUTDATED_MACHINE],
    ["on a machine from before, compacted too", "first", { homeMachineId: "m-old" }, FORK_FROM_HERE_OUTDATED_MACHINE]
  ];
  for (const [what, from, patch, reason] of cases) {
    const point = forkFromMessagePoint(messages, from);
    assert.ok(point, what);
    assert.equal(forkFromMessageRefusal(point, member(patch), (id) => forkToNewChatSupportFromHello(id === "m-exact" ? { exactForkCutSupported: true } : {}, "claude-code", "exactCut")), reason, what);
  }
});
