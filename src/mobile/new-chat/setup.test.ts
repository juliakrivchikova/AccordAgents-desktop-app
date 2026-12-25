import assert from "node:assert/strict";
import test from "node:test";
import type { HubNewChatOptions } from "../../shared/hubProtocol";
import type { NewChatMemberOption, NewChatProviderOffer } from "../../shared/newChat";
import type { ChatParticipant } from "../../shared/types";
import type { LeadPart, LeadPick, Offered } from "./lead";
import { entriesOf, inProject, setupOf, type Picks } from "./setup";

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

test("Default on a machine offers, and starts with, the efforts of the model that machine starts", () => {
  const providers = [{ ...CODEX, models: [{ id: "mini", label: "GPT mini", efforts: EFFORTS.slice(0, 1) }] }];
  const lead = leadOn({ kind: "codex-cli", model: undefined, homeMachineId: "box" }, { mainSessionProviders: providers, cliStart: { machines: { box: { "codex-cli": { model: "mini", modelLabel: "GPT mini" } } } } });
  assert.deepEqual(lead.part("effort")?.options.map(({ label }) => label), ["Default", "Low"]);
  const more = leadOn({ kind: "codex-cli", model: undefined, reasoningEffort: "low", homeMachineId: "box" }, { mainSessionProviders: providers.map((offer) => ({ ...offer, efforts: EFFORTS.slice(1) })), cliStart: { machines: { box: { "codex-cli": { model: "mini" } } } } });
  assert.deepEqual([more.participant.model, more.participant.reasoningEffort], [undefined, "low"], "also one the computer's own model does not take");
});

test("another provider starts from its own, at the place she chose, and an added one only on her computer", () => {
  const placed: LeadPick = { kind: "codex-cli", model: "mini", reasoningEffort: "low", homeMachineId: "box" };
  const picks = Object.fromEntries(leadOn(placed).part("provider")!.options.map(({ label, pick }) => [label, pick]));
  const claude = leadOn(picks["Claude Code"]);
  assert.deepEqual([claude.participant.kind, claude.participant.model, claude.participant.reasoningEffort, claude.participant.homeMachineId], ["claude-code", undefined, undefined, "box"]);
  const added = leadOn(picks["Z.ai"]);
  assert.deepEqual([added.participant.hostId, added.participant.homeMachineId], ["zai", undefined]);
  assert.deepEqual(added.part("machine")!.options.map(({ id, chosen, disabled }) => [id, chosen, disabled ?? false]), [["", true, false], ["box", false, true], ["old", false, true]]);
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
  assert.equal(leadOn(pick).refusal?.ofProject, true);
  assert.equal(leadOn(pick, {}, { project: "/u/api" }).refusal, undefined);
  assert.equal(leadOn(pick, {}, { project: "" }).refusal, undefined);
  assert.equal(leadOn({ kind: "codex-cli", homeMachineId: "old" }).refusal, undefined, "nobody knows its projects");
});

test("a machine she chose and is offered no more keeps the chat from starting until she chooses another place", () => {
  const chosen = leadOn({ kind: "codex-cli", access: "full-access" }).part("machine")!.options.find(({ id }) => id === "box")!.pick;
  const later = (machines: Offered["machines"], lead: LeadPick) => {
    const { lead: setup, refusal } = setupOf({ ...offeredWith({ defaultProject: "" }), machines }, { lead }, "");
    return { setup: setup!, refusal, place: setup!.parts.find(({ name }) => name === "machine")! };
  };
  const left: Array<Offered["machines"]> = [{ old: "Old box" }, {}];
  for (const machines of left) {
    const { setup, refusal, place } = later(machines, chosen);
    assert.equal(refusal?.ofPlace, true);
    assert.deepEqual([place.value, place.options.filter((option) => option.chosen).map(({ label, disabled }) => [label, disabled])], ["Cloud box", [["Cloud box", true]]]);
    assert.ok(!setup.mode.includes("this computer"));
    const here = later(machines, place.options.find(({ id }) => id === "")!.pick);
    assert.deepEqual([here.refusal, here.place?.value ?? "This computer", here.setup.participant.homeMachineId], [undefined, "This computer", undefined]);
  }
  assert.equal(later({ box: "Cloud box" }, chosen).refusal, undefined, "it is offered again");
  assert.equal(later({}, { ...chosen, kind: "claude-code", hostId: "zai" }).refusal?.ofPlace, undefined, "one that never runs on machines");
});

test("the note about the provider goes with the provider", () => {
  const options = { assistantNote: "Codex runs this chat." };
  assert.equal(leadOn(undefined, options).note, options.assistantNote);
  assert.equal(leadOn({ kind: "claude-code" }, options).note, undefined);
});

const MEMBERS = [member("drew"), member("gera"), member("cass", { unavailable: "Not signed in." }), member("cloudy", { machineId: "box", projects: ["/u/api"] })];
const started = (view: "classic" | undefined, text: string, picks: Picks = {}) => {
  const offered = offeredWith({ members: MEMBERS, defaultChatView: view });
  const setup = setupOf(offered, picks, text);
  const [create] = entriesOf(offered, setup, { text }).entries;
  assert.ok(create.kind === "conversation.create");
  return { handles: (create.payload.conversation.metadata.participants as ChatParticipant[]).map(({ handle }) => handle), refusal: setup.refusal };
};

test("the first message goes to the main session, whatever \"@\" it holds", () => {
  const offered = offeredWith({ members: MEMBERS });
  for (const text of ["Mail alice@example.com", "Update @types/node", "@drew look"]) {
    const { entries } = entriesOf(offered, setupOf(offered, {}, text), { text });
    const [create, , message] = entries;
    assert.ok(create.kind === "conversation.create");
    const [main] = create.payload.conversation.metadata.participants as ChatParticipant[];
    assert.deepEqual([entries.length, message!.hubDelivery?.targets], [3, [main!.id]], text);
  }
});

test("a chat with a main session starts with it alone; a classic one with those chosen and named", () => {
  assert.deepEqual(started(undefined, "@drew look").handles, ["main"]);
  assert.deepEqual(started("classic", "@drew look", { members: ["c-gera"] }), { handles: ["main", "drew", "gera"], refusal: undefined });
  assert.deepEqual(started("classic", "@cass look").refusal, { words: "Not signed in." });
  assert.equal(started("classic", "@cloudy look").refusal?.ofProject, true);
});

test("a member whose machine lacks the next project is left out of the chat for good, the others stay", () => {
  const offered = offeredWith({ members: MEMBERS, defaultChatView: "classic" });
  const chosen: Picks = { project: "/u/api", members: ["c-gera", "c-cloudy"] };
  assert.deepEqual(started("classic", "look", chosen).handles, ["main", "gera", "cloudy"]);
  const moved = inProject(offered, chosen, "/u/site");
  assert.deepEqual([started("classic", "look", moved).handles, moved.leftOut], [["main", "gera"], ["@cloudy"]]);
  const back = inProject(offered, moved, "/u/api");
  assert.deepEqual([started("classic", "look", back).handles, back.leftOut], [["main", "gera"], []]);
});
