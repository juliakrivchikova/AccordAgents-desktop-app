import assert from "node:assert/strict";
import test from "node:test";
import type { HubNewChatOptions } from "../../shared/hubProtocol";
import type { NewChatMemberOption, NewChatProviderOffer } from "../../shared/newChat";
import type { ChatParticipant } from "../../shared/types";
import type { LeadPart, LeadPick, Offered } from "./lead";
import { entriesOf, setupOf, type Picks } from "./setup";

const MAIN: ChatParticipant = { id: "main-session", handle: "main", roleConfigId: "main-session", kind: "codex-cli" };
const EFFORTS: NewChatProviderOffer["efforts"] = [{ id: "low", label: "Low" }, { id: "high", label: "High" }];
const CODEX: NewChatProviderOffer = { kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT", defaultModel: "gpt", models: [{ id: "mini", label: "GPT mini" }], efforts: EFFORTS };
const CLAUDE: NewChatProviderOffer = { ...CODEX, kind: "claude-code", label: "Claude Code", defaultModelLabel: "Opus", defaultModel: "opus", models: [], start: { access: "acceptEdits", reasoningEffort: "high" } };
const ADDED: NewChatProviderOffer = { ...CLAUDE, hostId: "zai", hostLabel: "Z.ai", label: "Z.ai", start: undefined };

const member = (handle: string, offer: Partial<NewChatMemberOption> = {}): NewChatMemberOption =>
  ({ configId: `c-${handle}`, uses: 0, participant: { id: `t-${handle}`, handle, roleConfigId: "engineer", kind: "codex-cli" }, ...offer });

const offeredWith = (options: Partial<HubNewChatOptions> = {}): Offered => ({
  roles: {},
  machines: { box: "Cloud box", old: "Old box" },
  options: {
    projects: [], defaultProject: "/u/site", mainSession: MAIN, assistant: MAIN, mainSessionProviders: [CODEX, CLAUDE, ADDED],
    members: [member("cloudy", { machineId: "box", projects: ["/u/api"] })],
    cliModes: { machines: { box: true, old: false }, neverAsking: { box: ["claude-code"] } }, ...options
  }
});
const leadOn = (pick?: LeadPick, options?: Partial<HubNewChatOptions>, picks?: Picks) => {
  const setup = setupOf(offeredWith(options), { ...picks, lead: pick }, "");
  const part = (name: LeadPart["name"]): LeadPart | undefined => setup.lead?.parts.find((one) => one.name === name);
  return { ...setup, lead: setup.lead!, part, participant: setup.lead!.participant };
};

test("the model and effort of her Settings stand before the list has them, until she chooses", () => {
  const options = { mainSession: { ...MAIN, model: "gpt-next", reasoningEffort: "xhigh" as const } };
  const own = leadOn(undefined, options);
  assert.deepEqual([own.participant.model, own.participant.reasoningEffort, own.lead.model], ["gpt-next", "xhigh", "gpt-next"]);
  const other = leadOn({ kind: "codex-cli", model: "mini" }, options);
  assert.deepEqual([other.participant.model, other.participant.reasoningEffort], ["mini", undefined], "an effort the other model may not have goes with the model");
  assert.ok(other.part("model")?.options.some(({ id }) => id === "gpt-next"), "there is a way back to it");
  const usual = leadOn({ kind: "codex-cli", model: undefined }, options);
  assert.deepEqual([usual.participant.model, usual.lead.model], [undefined, "GPT"], "Default is a choice too");
});

test("another provider starts from its own, at the place she chose, and an added one only on her computer", () => {
  const placed: LeadPick = { kind: "codex-cli", model: "mini", reasoningEffort: "low", homeMachineId: "box" };
  const picks = Object.fromEntries(leadOn(placed).part("provider")!.options.map(({ label, pick }) => [label, pick]));
  const claude = leadOn(picks["Claude Code"]);
  assert.deepEqual([claude.participant.kind, claude.participant.model, claude.participant.reasoningEffort, claude.participant.homeMachineId], ["claude-code", undefined, undefined, "box"]);
  const added = leadOn(picks["Z.ai"]);
  assert.deepEqual([added.participant.hostId, added.participant.homeMachineId, added.part("machine")?.options], ["zai", undefined, []]);
  assert.match(added.part("machine")?.note ?? "", /this computer only/);
});

test("what never asks, and Plan mode, are offered only where they run", () => {
  const offers = (pick: LeadPick, options?: Partial<HubNewChatOptions>) => {
    const { part, lead } = leadOn(pick, options);
    return [part("access")!.options.some(({ asks }) => asks), lead.plan !== undefined];
  };
  assert.deepEqual(offers({ kind: "codex-cli" }), [true, true]);
  assert.deepEqual(offers({ kind: "codex-cli", homeMachineId: "box" }), [true, true]);
  assert.deepEqual(offers({ kind: "codex-cli", homeMachineId: "old" }), [false, false]);
  assert.deepEqual(offers({ kind: "claude-code", homeMachineId: "box" }), [true, false]);
  assert.deepEqual(offers({ kind: "claude-code", homeMachineId: "old" }), [false, false]);
  assert.deepEqual(offers({ kind: "codex-cli" }, { cliModes: undefined }), [false, false], "a computer from before them");
  const moved = leadOn({ kind: "codex-cli", access: "full-access", plan: true, homeMachineId: "old" });
  assert.deepEqual([moved.participant.agentMode, moved.participant.permissions?.codexPlanMode], ["default", undefined], "chosen before the machine was");
});

test("the main session is not started on a machine without the project", () => {
  const pick: LeadPick = { kind: "codex-cli", homeMachineId: "box" };
  assert.match(leadOn(pick).refusal ?? "", /^Cloud box does not have this project/);
  assert.equal(leadOn(pick, {}, { project: "/u/api" }).refusal, undefined);
  assert.equal(leadOn(pick, {}, { project: "" }).refusal, undefined);
  assert.equal(leadOn({ kind: "codex-cli", homeMachineId: "old" }).refusal, undefined, "nobody knows its projects");
});

test("the note about the provider goes with the provider", () => {
  const options = { assistantNote: "Codex runs this chat." };
  assert.equal(leadOn(undefined, options).note, options.assistantNote);
  assert.equal(leadOn({ kind: "claude-code" }, options).note, undefined);
});

test("a chat with a main session starts with it alone; a classic one with those chosen and named", () => {
  const members = [member("drew"), member("gera"), member("cass", { unavailable: "Not signed in." }), member("cloudy", { machineId: "box", projects: ["/u/api"] })];
  const started = (view: "classic" | undefined, text: string, picks: Picks) => {
    const offered = offeredWith({ members, defaultChatView: view });
    const setup = setupOf(offered, picks, text);
    const [create] = entriesOf(offered, setup, { text });
    assert.ok(create.kind === "conversation.create");
    const handles = (create.payload.conversation.metadata.participants as ChatParticipant[]).map(({ handle }) => handle);
    return { handles, refusal: setup.refusal, left: setup.members?.left };
  };
  assert.deepEqual(started(undefined, "@drew look", {}).handles, ["main"]);
  assert.deepEqual(started("classic", "@drew look", { members: ["c-gera"] }), { handles: ["main", "drew", "gera"], refusal: undefined, left: [] });
  assert.equal(started("classic", "@cass look", {}).refusal, "Not signed in.");
  assert.match(started("classic", "@cloudy look", {}).refusal ?? "", /^@cloudy runs on Cloud box, which does not have this project/);
  assert.deepEqual(started("classic", "look", { members: ["c-cloudy"] }), { handles: ["main"], refusal: undefined, left: ["@cloudy"] });
  assert.deepEqual(started("classic", "look", { members: ["c-cloudy"], project: "/u/api" }).handles, ["main", "cloudy"]);
});
