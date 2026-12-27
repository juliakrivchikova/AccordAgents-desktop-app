import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { HubClient } from "../main/services/hubClient";
import { MACHINE_SETTINGS_PIN_REASON } from "./hubServer/requestChecks";
import { hub } from "./test/hubPhoneFixtures";

const DAY = 24 * 60 * 60_000;

test("the bodies a machine's settings name stay on the server past the upload day while the machine is in the roster, and go once it is not", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const roster = (withMachine: boolean) => h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" },
    ...(withMachine ? [{ deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1" }] : [])
  ] });
  assert.equal((await roster(true)).status, 200);
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const kept = await owner.uploadBytes(randomBytes(5_000));
  const stray = await owner.uploadBytes(randomBytes(5_000));
  assert.equal((await h.call(h.owner, "PUT", "/v3/machine-settings", { machineId: "m-1", sealed: "x", bodies: [kept.blobHash] })).status, 200);
  const blobs = h.storage.deviceEventBlobs();
  const renew = async () => blobs.pinOnly(await h.storage.hub().namedMachineSettingsHashes(), MACHINE_SETTINGS_PIN_REASON);
  // A sweep two days later, after the pins were renewed as the server does.
  await renew();
  for (const at of [2, 2.1, 2.2]) await blobs.collectOrphans({ now: Date.now() + at * DAY });
  assert.equal(await blobs.verify(kept), true, "what the machine's settings name is still there");
  assert.equal(await blobs.verify(stray), false, "an upload nothing names went after its day");
  // The machine read it, as it does, with its own key.
  const machineClient = new HubClient({ url: h.base, identity: async () => machine });
  assert.equal((await machineClient.downloadBytes(kept)).length, 5_000);

  // Another sealed document without it: let go at the next renewal.
  assert.equal((await h.call(h.owner, "PUT", "/v3/machine-settings", { machineId: "m-1", sealed: "y", bodies: [] })).status, 200);
  await renew();
  for (const at of [3, 3.1, 3.2]) await blobs.collectOrphans({ now: Date.now() + at * DAY });
  assert.equal(await blobs.verify(kept), false, "a body the document no longer names goes");

  // And a machine taken off the roster keeps nothing.
  const again = await owner.uploadBytes(randomBytes(5_000));
  assert.equal((await h.call(h.owner, "PUT", "/v3/machine-settings", { machineId: "m-1", sealed: "z", bodies: [again.blobHash] })).status, 200);
  assert.equal((await roster(false)).status, 200);
  await renew();
  for (const at of [4, 4.1, 4.2]) await blobs.collectOrphans({ now: Date.now() + at * DAY });
  assert.equal(await blobs.verify(again), false, "a removed machine's bodies go");

  // A document naming a body the server does not wholly have is not kept:
  // the machine would fail to read it.
  const never = `sha256:${"0".repeat(64)}`;
  const refused = await h.call(h.owner, "PUT", "/v3/machine-settings", { machineId: "m-1", sealed: "w", bodies: [never] });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body.missing, [never]);

  // What is not a body's hash is refused.
  assert.equal((await h.call(h.owner, "PUT", "/v3/machine-settings", { machineId: "m-1", sealed: "x", bodies: ["../etc"] })).status, 400);
});
