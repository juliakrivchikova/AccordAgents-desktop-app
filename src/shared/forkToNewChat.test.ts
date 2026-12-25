import assert from "node:assert/strict";
import test from "node:test";

import {
  forkFromMessagePoint,
  forkFromMessageRefusal,
  forkToNewChatLocalProviders,
  forkToNewChatReasonFromOffer,
  forkToNewChatReasonInChat,
  forkToNewChatSupportFromHello,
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

const OLDER_PROGRAM = "Its machine runs an older program. Upgrade its runtime in Settings → Machines.";

test("why a member cannot be forked to a new chat: one reason each, the same on the computer and on the phone", () => {
  const cases: Array<[what: string, member: Partial<ChatParticipant>, reason: string | undefined, other?: { computer?: Partial<Computer>; neverRan?: boolean }]> = [
    ["Claude Code", {}, undefined],
    ["Codex", { kind: "codex-cli" }, undefined],
    ["Antigravity", { kind: "gemini-cli" }, undefined],
    ["an added provider with its key", { hostId: "zai" }, undefined],
    ["Grok", { kind: "grok-cli" }, "Grok sessions cannot be forked from the app yet."],
    ["Antigravity on a Gemini API key", { kind: "gemini-cli", hostId: "gemini-key" }, "Antigravity sessions on a Gemini API key cannot be forked."],
    ["it waits for its cloud machine", { cloudRun: {} as ChatParticipant["cloudRun"] }, "It has no machine to run on yet."],
    ["it was set to run in the cloud before machines existed", { remoteExecution: "remote" }, "It has no machine to run on yet."],
    ["it never ran", {}, "It has not run yet, so it has no session to copy.", { neverRan: true }],
    ["it never ran on its machine", { homeMachineId: "m-new" }, "It has not run yet, so it has no session to copy.", { neverRan: true }],
    ["its added provider was removed", { hostId: "gone" }, "Its provider no longer exists."],
    ["its added provider was removed and nothing is detected yet", { hostId: "gone" }, "Its provider no longer exists.", { computer: { agents: [] } }],
    ["its added provider has no key", { hostId: "zai" }, "Z.ai GLM has no API key. Add one under Local CLI setup in Settings.", { computer: { hosts: [host("zai", "Z.ai GLM", false)] } }],
    ["on a machine", { homeMachineId: "m-new" }, undefined],
    ["on a machine, whatever the CLI here", { homeMachineId: "m-new" }, undefined, { computer: { agents: [ready("claude-code", { authentication: "required" })] } }],
    ["on a machine from before forks", { homeMachineId: "m-old" }, OLDER_PROGRAM],
    ["on a machine not seen yet", { homeMachineId: "m-unseen" }, "Its machine has not connected to this computer yet."],
    ["on a machine, through an added provider", { homeMachineId: "m-new", hostId: "zai" }, "Added providers run on this computer only."],
    ["Antigravity on a machine", { kind: "gemini-cli", homeMachineId: "m-new" }, undefined],
    ["Antigravity on a machine that forks only the others", { kind: "gemini-cli", homeMachineId: "m-no-antigravity" }, OLDER_PROGRAM],
    ["its CLI is signed out here", {}, "Claude Code requires sign-in.", { computer: { agents: [ready("claude-code", { authentication: "required" })] } }],
    ["its CLI is not here", { kind: "codex-cli" }, "Codex was not detected. Set it up to continue.", { computer: { agents: [ready("codex-cli", { detection: "not-detected" })] } }],
    ["its CLI fails to run", {}, "Claude Code was detected but failed to run.", { computer: { agents: [ready("claude-code", { runnable: "failed" })] } }],
    ["its CLI could not be checked", {}, "Claude Code readiness could not be verified.", { computer: { agents: [ready("claude-code", { detection: "unknown" })] } }],
    ["its CLI is still being checked", {}, "Claude Code readiness is being checked.", { computer: { agents: [ready("codex-cli")] } }],
    ["its CLI is turned off in Settings", { kind: "codex-cli" }, "Codex is disabled. Enable it in Settings.", { computer: { providers: [{ kind: "codex-cli", enabled: false }] } }],
    ["nothing is detected yet, so nobody is refused for a CLI", {}, undefined, { computer: { agents: [] } }]
  ];
  for (const [what, patch, reason, { computer: changed, neverRan = false } = {}] of cases) {
    const participant = member(patch);
    const computer = { ...COMPUTER, ...changed };
    const conversation = neverRan ? {} : { metadata: { participantSessions: [{ participantId: participant.id, sessionId: "s-1" }] }, messages: [reply("r-1")] };
    assert.equal(forkToNewChatReasonInChat({ participant, conversation, agents: computer.agents, providers: computer.providers, hosts: computer.hosts, machineSupport: supportOn(computer) }), reason, `${what}: on the computer`);
    assert.equal(forkToNewChatReasonFromOffer({ running: participant, answered: !neverRan, offer: offerOf(computer) }), reason, `${what}: on the phone`);
  }
});

test("a computer from before Antigravity's forks: the phone says which of the two has to be updated", () => {
  const { antigravityMachines: _notToldYet, localProviders, ...rest } = offerOf(COMPUTER);
  const offer = { ...rest, localProviders: localProviders.filter(({ kind }) => kind !== "gemini-cli") };
  const cases: Array<[Partial<ChatParticipant>, string | undefined]> = [
    [{ kind: "gemini-cli" }, "Your computer does not fork Antigravity sessions yet. Update AccordAgents on your computer."],
    [{ kind: "gemini-cli", homeMachineId: "m-new" }, OLDER_PROGRAM],
    [{ kind: "gemini-cli", homeMachineId: "m-unseen" }, "Its machine has not connected to this computer yet."],
    [{}, undefined]
  ];
  for (const [patch, reason] of cases) assert.equal(forkToNewChatReasonFromOffer({ running: member(patch), answered: true, offer }), reason, JSON.stringify(patch));
});

test("why a member cannot be forked from one message: its machine would copy past it, or Claude Code compacted the session after it", () => {
  const COMPACTED = "Its session was compacted after this message, so it cannot be copied up to here.";
  const OUTDATED = "Its machine runs an older program that cannot fork from a message. Upgrade its runtime in Settings → Machines.";
  const compaction: ForkReplyView = { id: "line", role: "system", metadata: { compaction: { outcome: "completed", participantId: "p-drew" } } };
  const messages = [reply("first", { workedMs: 1_000 }), compaction, reply("last", { workedMs: 1_000 })];
  const cases: Array<[what: string, from: string, member: Partial<ChatParticipant>, reason: string | undefined]> = [
    ["compacted after it", "first", {}, COMPACTED],
    ["Codex copies through a compaction", "first", { kind: "codex-cli" }, undefined],
    ["at the newest turn the whole session is copied", "last", {}, undefined],
    ["on a machine that cuts exactly", "last", { homeMachineId: "m-exact" }, undefined],
    ["on a machine from before", "last", { homeMachineId: "m-old" }, OUTDATED],
    ["on a machine from before, compacted too", "first", { homeMachineId: "m-old" }, OUTDATED]
  ];
  for (const [what, from, patch, reason] of cases) {
    const point = forkFromMessagePoint(messages, from);
    assert.ok(point, what);
    assert.equal(forkFromMessageRefusal(point, member(patch), (id) => forkToNewChatSupportFromHello(id === "m-exact" ? { exactForkCutSupported: true } : {}, "claude-code", "exactCut")), reason, what);
  }
});
