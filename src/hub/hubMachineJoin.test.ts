import assert from "node:assert/strict";
import test from "node:test";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { signHubText } from "../main/services/hubAuth";
import { sealChannelPayload } from "../main/services/machineChannelSealing";
import { machineClaimConfirmation, machineClaimConfirmed, machineJoinKeys, newMachineJoinSecret } from "../main/services/machineJoinCrypto";
import {
  hubMachineClaimSigningText, hubMachineInviteSigningText, machineServerLink, normalHubUrl, parseMachineServerLink, type HubMachineClaim, type HubMachineInvite
} from "../shared/machineJoin";
import { HubClient } from "../main/services/hubClient";
import { MachineJoinRefused, joinByServerLink } from "../main/services/machineJoinClient";
import { machineClaimRefusal, makeMachineInvite, sealMachineEnrollment } from "../main/services/machineJoinOwner";
import { MobilePairingService } from "../main/services/mobilePairing";
import { hub } from "./test/hubPhoneFixtures";

type Hub = Awaited<ReturnType<typeof hub>>;

async function invite(h: Hub, expiresInMs = 24 * 60 * 60_000) {
  const secret = newMachineJoinSecret();
  const keys = machineJoinKeys(secret);
  const record: HubMachineInvite = {
    version: 1, inviteId: `machine-invite-${crypto.randomUUID()}`, hubId: "hub-phone-test", issuerDeviceId: h.owner.originId,
    tokenHash: keys.tokenHash, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + expiresInMs).toISOString()
  };
  const sealedPackage = await sealChannelPayload({ version: 1, inviteId: record.inviteId, ownerName: "Lena" }, keys.sealKey);
  const answer = await h.call(h.owner, "PUT", "/v1/machine-invites", { invite: record, signature: signHubText(h.owner, hubMachineInviteSigningText(record)), sealedPackage });
  return { secret, keys, record, sealedPackage, answer };
}

function claimFor(h: Hub, record: HubMachineInvite, machine = createDeviceIdentity(new Date().toISOString())) {
  const claim: HubMachineClaim = {
    version: 1, inviteId: record.inviteId, hubId: "hub-phone-test", deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64,
    name: "Alex’s Mac Studio", platform: "linux-arm64", claimedAt: new Date().toISOString()
  };
  return { machine, claim, claimSignature: signHubText(machine, hubMachineClaimSigningText(claim)) };
}

async function post(h: Hub, path: string, body: unknown) {
  const response = await fetch(`${h.base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test("a Server link is checked without being spent, claimed by one machine, and accepted by its owner", async (t) => {
  const h = await hub(t);
  const made = await invite(h);
  assert.equal(made.answer.status, 200);
  for (let i = 0; i < 2; i += 1) {
    const checked = await post(h, "/v1/machine/join", { token: made.keys.token });
    assert.equal(checked.status, 200);
    assert.equal(checked.body.state, "open");
    assert.equal(checked.body.sealedPackage, made.sealedPackage);
  }
  const first = claimFor(h, made.record);
  const request = { token: made.keys.token, claim: first.claim, claimSignature: first.claimSignature,
    confirmation: machineClaimConfirmation(made.keys.confirmKey, first.claim) };
  assert.deepEqual((await post(h, "/v1/machine/enroll", request)).body, { ok: true, state: "pending" });
  // Asked again, the same machine learns where it stands; another is refused.
  assert.deepEqual((await post(h, "/v1/machine/enroll", request)).body, { ok: true, state: "pending" });
  const second = claimFor(h, made.record);
  assert.equal((await post(h, "/v1/machine/enroll", { ...request, claim: second.claim, claimSignature: second.claimSignature })).status, 410);
  assert.equal((await post(h, "/v1/machine/join", { token: made.keys.token })).body.state, "pending");

  // The owner reads the claim and checks the confirmation with its own key.
  const roster = await h.call(h.owner, "GET", "/v1/roster");
  const claims = roster.body.machineClaims as Array<{ claim: HubMachineClaim; confirmation: string; inviteSignature: string }>;
  assert.equal(claims.length, 1);
  assert.equal(claims[0].claim.deviceId, first.machine.originId);
  assert.ok(machineClaimConfirmed(made.keys.confirmKey, claims[0].claim, claims[0].confirmation));
  assert.ok(!machineClaimConfirmed(machineJoinKeys(newMachineJoinSecret()).confirmKey, claims[0].claim, claims[0].confirmation));

  const sealedEnrollment = await sealChannelPayload({ hello: "machine" }, made.keys.sealKey);
  const settle = { inviteId: made.record.inviteId, deviceId: first.machine.originId, outcome: "accepted", sealedEnrollment };
  assert.equal((await h.call(h.owner, "PUT", "/v1/machine-claims", settle)).status, 200);
  assert.equal((await h.call(h.owner, "PUT", "/v1/machine-claims", settle)).status, 200, "settled the same way again is no change");
  assert.equal((await h.call(h.owner, "PUT", "/v1/machine-claims", { inviteId: made.record.inviteId, deviceId: first.machine.originId, outcome: "refused" })).status, 409);
  assert.deepEqual((await post(h, "/v1/machine/enroll", request)).body, { ok: true, state: "accepted", sealedEnrollment });
  assert.deepEqual((await h.call(h.owner, "GET", "/v1/roster")).body.machineClaims, []);
});

test("a machine cannot claim a link with a key it does not hold, another server's id, or after the link lapsed", async (t) => {
  const h = await hub(t);
  const made = await invite(h);
  const { claim, claimSignature, machine } = claimFor(h, made.record);
  const confirmation = machineClaimConfirmation(made.keys.confirmKey, claim);
  const other = createDeviceIdentity(new Date().toISOString());
  assert.equal((await post(h, "/v1/machine/enroll", { token: made.keys.token, claim, claimSignature: signHubText(other, hubMachineClaimSigningText(claim)), confirmation })).status, 400);
  const elsewhere = { ...claim, hubId: "another-hub" };
  assert.equal((await post(h, "/v1/machine/enroll", { token: made.keys.token, claim: elsewhere, claimSignature: signHubText(machine, hubMachineClaimSigningText(elsewhere)), confirmation })).status, 400);
  assert.equal((await post(h, "/v1/machine/enroll", { token: machineJoinKeys(newMachineJoinSecret()).token, claim, claimSignature, confirmation })).status, 410);

  const lapsed = await invite(h, 50);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const late = claimFor(h, lapsed.record);
  assert.equal((await post(h, "/v1/machine/join", { token: lapsed.keys.token })).status, 410);
  assert.equal((await post(h, "/v1/machine/enroll", { token: lapsed.keys.token, claim: late.claim, claimSignature: late.claimSignature,
    confirmation: machineClaimConfirmation(lapsed.keys.confirmKey, late.claim) })).status, 410);
});

test("a key already on the roster does not become a machine by a link, and only the owner makes links and settles claims", async (t) => {
  const h = await hub(t);
  const made = await invite(h);
  const owned = claimFor(h, made.record, h.owner);
  assert.equal((await post(h, "/v1/machine/enroll", { token: made.keys.token, claim: owned.claim, claimSignature: owned.claimSignature,
    confirmation: machineClaimConfirmation(made.keys.confirmKey, owned.claim) })).status, 409);

  const stranger = createDeviceIdentity(new Date().toISOString());
  assert.equal((await h.call(stranger, "PUT", "/v1/machine-invites", { invite: made.record, signature: "x", sealedPackage: made.sealedPackage })).status, 401);
  // A signature by anyone but the owner does not register a link.
  const forged = { ...made.record, inviteId: `machine-invite-${crypto.randomUUID()}` };
  assert.equal((await h.call(h.owner, "PUT", "/v1/machine-invites", { invite: forged, signature: signHubText(stranger, hubMachineInviteSigningText(forged)), sealedPackage: made.sealedPackage })).status, 400);
});

test("a Server link reads back as the server's address and its secret, and nothing else is one", () => {
  const secret = newMachineJoinSecret();
  const link = machineServerLink("https://hub.example.com/", secret);
  assert.equal(link, `https://hub.example.com/join#${secret}`);
  assert.deepEqual(parseMachineServerLink(` ${link} `), { hubUrl: "https://hub.example.com", secret });
  assert.equal(parseMachineServerLink(`http://hub.example.com/join#${secret}`), undefined, "plain http only for this computer");
  assert.equal(parseMachineServerLink(`https://hub.example.com/join?x=1#${secret}`), undefined);
  assert.equal(parseMachineServerLink(`https://hub.example.com/join#${secret.slice(1)}`), undefined);
  assert.equal(parseMachineServerLink("not a link"), undefined);
  assert.deepEqual(parseMachineServerLink(`http://127.0.0.1:8443/join#${secret}`), { hubUrl: "http://127.0.0.1:8443", secret });
  // The address in settings may be spelled otherwise; the link, its package
  // and the enrollment name it in one form, so a machine is not refused for it.
  const spelled = "https://Hub.Example.com:443/";
  assert.equal(normalHubUrl(spelled), "https://hub.example.com");
  assert.equal(parseMachineServerLink(machineServerLink(spelled, secret))?.hubUrl, normalHubUrl(spelled));
});

/** The owner's computer as the desktop runs it: reads the roster, checks
 *  each claim, names the machine on the roster, seals its enrollment. */
async function ownerAdmits(h: Hub, owner: HubClient, confirmKey: Buffer, pairing: MobilePairingService) {
  for (;;) {
    const roster = await owner.roster();
    const record = roster.machineClaims?.[0];
    if (!record) { await new Promise((resolve) => setTimeout(resolve, 10)); continue; }
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, confirmKey), undefined);
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, machineJoinKeys(newMachineJoinSecret()).confirmKey), "bad-confirmation");
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, undefined), "unknown-link");
    await owner.setRoster([
      { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "This computer" },
      { deviceId: record.claim.deviceId, publicKeyDerBase64: record.claim.publicKeyDerBase64, role: "machine", name: record.claim.name, machineId: "m-1" }
    ]);
    const enrollment = (await pairing.createPairing({ purpose: "machine-host", hubUrl: h.base, ttlMinutes: 60 })).package;
    await owner.settleMachineClaim({ inviteId: record.invite.inviteId, deviceId: record.claim.deviceId, outcome: "accepted",
      sealedEnrollment: await sealMachineEnrollment(h.owner, record, enrollment) });
    return { record, enrollment };
  }
}

test("a machine joins by a Server link: the server proves its key, the owner accepts, the machine gets its enrollment pinned to that server", async (t) => {
  const hubKey = createDeviceIdentity(new Date().toISOString());
  const h = await hub(t, { hubKey });
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const made = await makeMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: hubKey.publicKeyDerBase64 }, ownerName: "Lena" });
  await owner.putMachineInvite(made.invite, made.signature, made.sealedPackage);
  const machine = createDeviceIdentity(new Date().toISOString());
  const progress: string[] = [];
  const joining = joinByServerLink({ link: made.link, identity: machine, name: "Alex’s\nMac Studio", platform: "linux-arm64", pollMs: 20,
    onProgress: (step) => progress.push(step.step === "checked" ? `checked:${step.ownerName}` : step.step) });
  const admitted = await ownerAdmits(h, owner, made.confirmKey, new MobilePairingService({ getOrCreateDeviceIdentity: async () => h.owner }));
  const enrollment = await joining;
  assert.equal(admitted.record.claim.name, "Alex’s Mac Studio", "a name is one line");
  assert.deepEqual(enrollment, { ...admitted.enrollment, hubUrl: h.base, hubId: "hub-phone-test", hubKey: hubKey.publicKeyDerBase64 });
  assert.equal(progress[0], "checked:Lena");
  assert.ok(progress.includes("waiting"));
  // The machine reads as itself, through a client that wants the server's proof.
  const pinned = new HubClient({ url: h.base, identity: async () => machine, expect: async () => ({ hubId: enrollment.hubId, hubKey: enrollment.hubKey }) });
  assert.equal((await pinned.me()).deviceId, machine.originId);
  // Used, the link opens nothing for another machine.
  await assert.rejects(joinByServerLink({ link: made.link, identity: createDeviceIdentity(new Date().toISOString()), name: "Other", platform: "linux-arm64", pollMs: 20 }),
    (error: unknown) => error instanceof MachineJoinRefused && /already used or has expired/.test(error.message));
});

test("a machine does not claim a link on a server that cannot prove the key the link names", async (t) => {
  const h = await hub(t, { hubKey: createDeviceIdentity(new Date().toISOString()) });
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const claimed = createDeviceIdentity(new Date().toISOString());
  const made = await makeMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: claimed.publicKeyDerBase64 }, ownerName: "Lena" });
  await owner.putMachineInvite(made.invite, made.signature, made.sealedPackage);
  await assert.rejects(joinByServerLink({ link: made.link, identity: createDeviceIdentity(new Date().toISOString()), name: "VM", platform: "linux-arm64", pollMs: 20 }),
    /could not prove it is that server\. Nothing was sent to it/);
  assert.deepEqual((await owner.roster()).machineClaims, [], "nothing was claimed");
  // A link whose secret is not the one the server's package was sealed with opens nothing.
  const wrong = made.link.replace(/#.*/, `#${newMachineJoinSecret()}`);
  await assert.rejects(joinByServerLink({ link: wrong, identity: createDeviceIdentity(new Date().toISOString()), name: "VM", platform: "linux-arm64", pollMs: 20 }), MachineJoinRefused);
});
