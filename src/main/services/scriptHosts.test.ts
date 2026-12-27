import assert from "node:assert/strict";
import test from "node:test";
import { ChatScripts, scriptsElsewhere } from "./scriptHosts";
import { approvedScript, finishedRuns } from "./scripts/test/scriptHarness";
import { twoComputers } from "./scripts/test/twoComputers";

/** One chat's tasks on the computer and on a machine, as a member on each
 *  of them works with them. */
async function stand(t: test.TestContext) {
  const computers = await twoComputers(t);
  const { desktop, hub, machine } = computers;
  const asked = (scripts: ChatScripts, request: Record<string, unknown>, conversationId = "chat-1") =>
    scripts.proposeChange({ conversationId, requesterParticipantId: "p-taylor", requesterLabel: "@taylor", request: request as never });
  return {
    ...computers, asked,
    onDesktop: new ChatScripts(desktop.service, (conversationId, operation) => scriptsElsewhere(hub, "desktop", conversationId, operation)),
    onMachine: new ChatScripts(machine.service, (conversationId, operation) => scriptsElsewhere(hub, "box", conversationId, operation))
  };
}

test("a member sees its chat's tasks on every computer, and switches off, runs, reads and deletes one that is elsewhere", async (t) => {
  const { asked, desktop, onDesktop, onMachine } = await stand(t);
  const left = await approvedScript(desktop, { name: "Left on the computer" });
  const { scripts, note } = await onMachine.listForAgent("chat-1");
  assert.equal(note, undefined);
  assert.deepEqual(scripts.map((item) => [item.scriptId, item.host, item.runsElsewhere, item.enabled]), [[left.scriptId, "the User's computer", true, true]]);
  assert.equal(JSON.stringify(scripts).includes("sekret-value-123"), false);

  assert.deepEqual(await asked(onMachine, { op: "run_now", scriptId: left.scriptId }), { kind: "ran", scriptId: left.scriptId, name: "Left on the computer" });
  await finishedRuns(desktop, left.scriptId);
  assert.equal((await onMachine.runs(left.scriptId, "chat-1")).length, 1);

  const off = await asked(onMachine, { op: "disable", scriptId: left.scriptId, reason: "It moved." });
  if (off.kind !== "approval") throw new Error("unreachable");
  assert.equal(off.summary, 'Switch off the scheduled task "Left on the computer" on this Mac');
  assert.deepEqual([off.request.hostId, off.request.reason], ["desktop", "It moved."]);
  await onMachine.assertApprovable(off.request, "chat-1");
  assert.match(await onMachine.applyApproved(off.request, "chat-1"), /Switched off/);
  assert.equal((await desktop.service.summary(left.scriptId)).enabled, false);
  assert.equal(await onMachine.isOn(left.scriptId, "chat-1"), false);
  await onMachine.setEnabled(left.scriptId, true, "chat-1");
  assert.equal(await onDesktop.isOn(left.scriptId, "chat-1"), true);

  await assert.rejects(asked(onMachine, { op: "update", scriptId: left.scriptId }), /only a member there changes its code/);
  const gone = await asked(onMachine, { op: "delete", scriptId: left.scriptId });
  if (gone.kind !== "approval") throw new Error("unreachable");
  await onMachine.applyApproved(gone.request, "chat-1");
  assert.deepEqual(await desktop.service.list(), []);
});

test("a task of another chat is neither seen nor touched from elsewhere, and a computer that is away is named", async (t) => {
  const { asked, desktop, link, machine, onDesktop, onMachine } = await stand(t);
  const here = await approvedScript(desktop);
  const there = await approvedScript(machine, { name: "On the machine" });
  assert.deepEqual((await onMachine.listForAgent("chat-other")).scripts, []);
  for (const op of ["run_now", "disable", "delete"]) await assert.rejects(asked(onMachine, { op, scriptId: here.scriptId }, "chat-other"), /not in this chat/);
  await assert.rejects(onMachine.runs(here.scriptId, "chat-other"), /not in this chat/);
  await assert.rejects(onMachine.setEnabled(here.scriptId, false, "chat-other"), /not in this chat/);

  link.connected = false;
  const unknown = await onDesktop.listForAgent("chat-1");
  assert.match(unknown.note ?? "", /Not listed: tasks on Box/);
  await assert.rejects(asked(onDesktop, { op: "disable", scriptId: there.scriptId }), /not connected \(Box\)/);
  link.connected = true;
  await onDesktop.listForAgent("chat-1");
  link.connected = false;
  const known = (await onDesktop.listForAgent("chat-1")).scripts.find((item) => item.scriptId === there.scriptId);
  assert.equal(known?.hostConnected, false, "what it last said, marked");
  await assert.rejects(asked(onDesktop, { op: "run_now", scriptId: there.scriptId }), /Box is not connected right now/);
});

test("switching on a task elsewhere waits for the keys it misses there, as here", async (t) => {
  const { asked, desktop, onMachine } = await stand(t);
  const { scriptId } = await approvedScript(desktop);
  await desktop.service.setEnabled(scriptId, false);
  await desktop.service.deleteSecret(scriptId, "ALERT_KEY");
  const on = await asked(onMachine, { op: "enable", scriptId });
  if (on.kind !== "approval") throw new Error("unreachable");
  assert.deepEqual(on.missingSecretNames, ["ALERT_KEY"]);
  await assert.rejects(onMachine.applyApproved(on.request, "chat-1"), /Enter the key ALERT_KEY on the desktop first/);
  await desktop.service.setSecret(scriptId, "ALERT_KEY", "again");
  await onMachine.applyApproved(on.request, "chat-1");
  assert.equal((await desktop.service.summary(scriptId)).enabled, true);
});
