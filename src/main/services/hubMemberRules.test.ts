import assert from "node:assert/strict";
import test from "node:test";
import type { HubMemberRules } from "../../shared/hubProtocol";
import type { ChatParticipantConfig, ChatRoleConfig } from "../../shared/types";
import type { HubClient } from "./hubClient";
import { HubMemberRulesPublisher, memberRulesFrom } from "./hubMemberRules";
import { validMemberRules } from "../../hub/hubServer/requestChecks";

test("her roles and saved members, as the server holds machines to them", () => {
  const rules = memberRulesFrom({
    chatRoleConfigs: [
      { id: "lead", participantDefaults: { manageRolesParticipants: "allow", requestParticipants: "allow" } },
      { id: "plain" }
    ] as unknown as ChatRoleConfig[],
    chatParticipantConfigs: [
      { id: "preset-qa", handle: "qa", roleConfigId: "plain", homeMachineId: "machine-1", agentMode: "plan", permissions: { workspaceWrite: true }, model: "m" }
    ] as unknown as ChatParticipantConfig[]
  });
  assert.deepEqual(rules, {
    version: 1,
    roles: { lead: { manageRolesParticipants: "allow", requestParticipants: "allow" }, plain: { manageRolesParticipants: "deny" } },
    presets: { "preset-qa": { handle: "qa", roleConfigId: "plain", homeMachineId: "machine-1", agentMode: "plan", permissions: { workspaceWrite: true } } },
    // Her compaction switch, on unless turned off (the User, 2026-12-03).
    compactWithoutAsking: true
  });
});

test("each machine's program goes with her rules: the server holds a phone's or a machine's turns to one that cannot run a member's mode", () => {
  const settings = { chatRoleConfigs: [] as ChatRoleConfig[], chatParticipantConfigs: [] as ChatParticipantConfig[] };
  assert.deepEqual(memberRulesFrom(settings, { "m-new": true, "m-old": false }).machineCliModes, { "m-new": true, "m-old": false });
  assert.equal("machineCliModes" in memberRulesFrom(settings, {}), false, "no machine has greeted: nothing said");
  assert.equal("machineCliModes" in memberRulesFrom(settings), false);
  const withFiles = memberRulesFrom(settings, undefined, undefined, { "m-new": true, "m-old": false });
  assert.deepEqual(withFiles.machineFileAttachments, { "m-new": true, "m-old": false });
  assert.deepEqual(validMemberRules(JSON.parse(JSON.stringify(withFiles))).machineFileAttachments, { "m-new": true, "m-old": false });
});

test("Hub MemberRules refuses file-bearing phone sends targeting an outdated remote machine", async () => {
  const { MemberRules } = await import("../../hub/hubOps/memberRules");
  const rulesDoc = {
    version: 1,
    roles: {},
    presets: {},
    machineFileAttachments: { "m-old": false, "m-new": true }
  };
  const memberRules = new MemberRules({
    storage: {
      hub: () => ({ document: async () => ({ value: rulesDoc }) })
    } as never
  });
  const conversation = {
    id: "c1",
    metadata: {
      participants: [
        { id: "p-old", homeMachineId: "m-old" },
        { id: "p-new", homeMachineId: "m-new" }
      ]
    }
  } as never;
  const devices = [
    { deviceId: "d-old", role: "machine", machineId: "m-old", name: "Build Box" },
    { deviceId: "d-new", role: "machine", machineId: "m-new", name: "Fresh Box" }
  ] as never;
  assert.match((await memberRules.fileAttachmentsRefusal(conversation, ["p-old"], devices)) ?? "", /Build Box runs an older program that cannot receive attached files/);
  assert.equal(await memberRules.fileAttachmentsRefusal(conversation, ["p-new"], devices), undefined);
});

test("her \"Any agent can start an Accord\" goes with her rules, as the server reads them", () => {
  const settings = { chatRoleConfigs: [] as ChatRoleConfig[], chatParticipantConfigs: [] as ChatParticipantConfig[] };
  assert.equal("accordFromAnySession" in memberRulesFrom(settings), false, "off unless turned on");
  assert.equal("accordFromAnySession" in memberRulesFrom({ ...settings, newChatDefaults: { compactWithoutAsking: true } }), false);
  const on = memberRulesFrom({ ...settings, newChatDefaults: { compactWithoutAsking: true, accordFromAnySession: true } });
  assert.equal(on.accordFromAnySession, true);
  assert.equal(validMemberRules(JSON.parse(JSON.stringify(on))).accordFromAnySession, true, "the server keeps it");
  assert.equal("accordFromAnySession" in validMemberRules({ ...on, accordFromAnySession: "yes" }), false, "only true turns it on");
});

test("published whatever else is paired, once per change, and again until the server has them", async () => {
  const sent: HubMemberRules[] = [];
  let fail = true;
  const client = { setMemberRules: async (rules: HubMemberRules) => {
    if (fail) throw new Error("The hub answered 404.");
    sent.push(rules);
    return { ok: true };
  } } as unknown as HubClient;
  let rules: HubMemberRules = { version: 1, roles: {}, presets: {} };
  const logged: string[] = [];
  const publisher = new HubMemberRulesPublisher({ client: () => client, rules: async () => rules, log: (event) => { logged.push(event); } });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  publisher.publish();
  await settle();
  assert.deepEqual(logged, ["hub.member-rules.error"], "a server that does not take them yet is tried again later");
  fail = false;
  publisher.publish();
  await settle();
  publisher.publish();
  await settle();
  assert.equal(sent.length, 1, "unchanged rules are not sent again");
  rules = { version: 1, roles: { lead: { manageRolesParticipants: "allow" } }, presets: {} };
  publisher.publish();
  await settle();
  assert.equal(sent.length, 2);
  publisher.reset();
  publisher.publish();
  await settle();
  assert.equal(sent.length, 3, "another server gets them again");
});
