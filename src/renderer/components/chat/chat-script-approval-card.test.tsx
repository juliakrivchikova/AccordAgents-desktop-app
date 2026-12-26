import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { ChatScriptChangeRequest } from "../../../shared/scripts";
import type { ChatAppToolApproval } from "../../../shared/types";
import { ChatScriptApprovalCard } from "./chat-script-approval-card";

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const REQUEST = {
  op: "create", scriptId: "s1", revisionId: "r1", name: "My PRs auto-review", hostId: "desktop", hostLabel: "This Mac", hostPhrase: "this Mac", scheduleText: "Every minute",
  description: "Reads PR links from new messages and wakes the chat for a review.", reason: "Moved from the old chat.", runtime: "node", fileCount: 2, totalBytes: 13_005,
  timeoutSeconds: 120, secretNames: ["SLACK_TOKEN"], chatLabels: { c1: "Auto-review" }, participantLabels: {},
  permissions: { chatIds: ["c1"], participantIds: [], maxWakeupsPerHour: 30 }
} as unknown as ChatScriptChangeRequest;
const APPROVAL = { id: "a1", status: "pending", requesterParticipantId: "p1", requesterHandle: "gera", createdAt: "2026-11-25T13:15:00.000Z" } as unknown as ChatAppToolApproval;

async function rendered(setScriptSecret: (request: unknown) => Promise<{ savedSecretNames: string[] }>, request: ChatScriptChangeRequest = REQUEST,
  scripts: Array<{ id: string; savedSecretNames: string[] }> = []) {
  const answers: unknown[][] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    listScripts: async () => scripts, onScriptsUpdated: () => () => undefined, setScriptSecret,
    getScriptRevision: async () => ({ entry: "main.mjs", files: [{ path: "main.mjs", content: "run()" }] })
  };
  let renderer: ReturnType<typeof create> | undefined;
  await act(async () => {
    renderer = create(<ChatScriptApprovalCard approval={APPROVAL} request={request} participants={[]} submitting={false}
      onRespond={async (...args) => { answers.push(args); }} />);
  });
  const root = renderer!.root;
  const button = (text: string) => root.find((node) => node.type === "button" && textOf(node).startsWith(text));
  return { root, answers, button, press: (text: string) => act(async () => { button(text).props.onClick(); }) };
}

test("a scheduled task's card says its name and when it runs and asks for its key; everything else is under Details", async () => {
  const card = await rendered(async () => ({ savedSecretNames: [] }));
  const shown = textOf(card.root.findByProps({ className: "chat-script-approval-content" }));
  assert.equal(shown, "My PRs auto-reviewEvery minute on this MacSLACK_TOKENDetails");
  await card.press("Details");
  const details = textOf(card.root.findByProps({ className: "chat-script-approval-details" }));
  for (const part of ["Reads PR links", "Moved from the old chat.", "Auto-review", "120 s per run", "agents never see them", "Show code: node, 2 files, 12.7 KB", "full permissions on this Mac"]) {
    assert.ok(details.includes(part), part);
  }
  await card.press("Show code");
  assert.match(textOf(card.root), /run\(\)/);
});

test("the key is saved as she approves, on the computer that runs the task, and a key that was not saved approves nothing", async () => {
  const saved: unknown[] = [];
  const card = await rendered(async (request) => { saved.push(request); return { savedSecretNames: ["SLACK_TOKEN"] }; });
  assert.equal(card.button("Approve and run").props.disabled, true, "no key yet");
  const type = (value: string) => act(async () => { card.root.find((node) => node.type === "input").props.onChange({ target: { value } }); });
  await type("xoxp-1");
  assert.equal(card.button("Approve and run").props.disabled, false);
  await card.press("Approve and run");
  assert.deepEqual(saved, [{ scriptId: "s1", hostId: "desktop", name: "SLACK_TOKEN", value: "xoxp-1" }]);
  assert.deepEqual(card.answers, [["a1", true, "once"]]);

  const refused = await rendered(async () => { throw new Error("The keychain is locked."); });
  await act(async () => { refused.root.find((node) => node.type === "input").props.onChange({ target: { value: "x" } }); });
  await refused.press("Approve and run");
  assert.deepEqual(refused.answers, []);
  assert.match(textOf(refused.root), /The keychain is locked\./);
  await refused.press("Decline");
  assert.deepEqual(refused.answers, [["a1", false]]);
});

test("switching on a task asks for its missing key on the card and saves it as she approves; switching off and deleting ask for none", async () => {
  const switchOn = { ...REQUEST, op: "enable", revisionId: undefined, fileCount: 0, totalBytes: 0, keysToEnter: ["SLACK_TOKEN"] } as unknown as ChatScriptChangeRequest;
  const saved: unknown[] = [];
  const card = await rendered(async (request) => { saved.push(request); return { savedSecretNames: ["SLACK_TOKEN"] }; }, switchOn);
  assert.equal(textOf(card.root.findByProps({ className: "chat-script-approval-content" })), "My PRs auto-reviewEvery minute on this MacSLACK_TOKENDetails");
  assert.equal(card.button("Switch on").props.disabled, true, "no key yet");
  await act(async () => { card.root.find((node) => node.type === "input").props.onChange({ target: { value: "xoxp-2" } }); });
  await card.press("Switch on");
  assert.deepEqual(saved, [{ scriptId: "s1", hostId: "desktop", name: "SLACK_TOKEN", value: "xoxp-2" }]);
  assert.deepEqual(card.answers, [["a1", true, "once"]]);
  await card.press("Details");
  const details = textOf(card.root.findByProps({ className: "chat-script-approval-details" }));
  assert.ok(details.includes("agents never see them"), "where its keys are kept");
  assert.ok(!details.includes("full permissions"), "nothing is installed");

  for (const op of ["disable", "delete"]) {
    const other = await rendered(async () => ({ savedSecretNames: [] }), { ...switchOn, op } as ChatScriptChangeRequest);
    assert.equal(other.root.findAll((node) => node.type === "input").length, 0, op);
  }
  // Its keys were saved when it was proposed: nothing to type, even where
  // the computer that runs it cannot say which keys it has.
  const saved2 = await rendered(async () => ({ savedSecretNames: [] }), { ...switchOn, keysToEnter: undefined } as ChatScriptChangeRequest);
  assert.equal(saved2.root.findAll((node) => node.type === "input").length, 0);
  assert.equal(saved2.button("Switch on").props.disabled, false);
  // The computer says what is saved now: a key deleted after the card was
  // raised is asked for; one saved since is not.
  const deletedSince = await rendered(async () => ({ savedSecretNames: [] }), { ...switchOn, keysToEnter: undefined } as ChatScriptChangeRequest, [{ id: "s1", savedSecretNames: [] }]);
  assert.equal(deletedSince.root.findAll((node) => node.type === "input").length, 1);
  assert.equal(deletedSince.button("Switch on").props.disabled, true);
  const savedSince = await rendered(async () => ({ savedSecretNames: [] }), switchOn, [{ id: "s1", savedSecretNames: ["SLACK_TOKEN"] }]);
  assert.equal(savedSince.root.findAll((node) => node.type === "input").length, 0);
  assert.equal(savedSince.button("Switch on").props.disabled, false);
});

test("a change made without a card ends its line with what was done, a task that runs with its schedule", async () => {
  (window as unknown as { consensus: unknown }).consensus = { listScripts: async () => [], onScriptsUpdated: () => () => undefined };
  const ended = async (op: string, status = "auto-applied"): Promise<string> => {
    let renderer: ReturnType<typeof create> | undefined;
    await act(async () => {
      renderer = create(<ChatScriptApprovalCard approval={{ ...APPROVAL, status } as ChatAppToolApproval} request={{ ...REQUEST, op } as ChatScriptChangeRequest}
        participants={[]} submitting={false} onRespond={async () => undefined} />);
    });
    return textOf(renderer!.root);
  };
  assert.match(await ended("create"), /Created · Every minute/);
  assert.match(await ended("update"), /Updated · Every minute/);
  assert.match(await ended("enable"), /Switched on · Every minute/);
  assert.match(await ended("disable"), /Switched off/);
  assert.doesNotMatch(await ended("disable"), /Every minute/);
  assert.match(await ended("delete"), /Deleted/);
  assert.match(await ended("update", "approved"), /Approved · Every minute/);
});
