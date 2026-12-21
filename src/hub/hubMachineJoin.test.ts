import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { tarOf } from "../main/services/machineRuntimeArchive";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { signHubText } from "../main/services/hubAuth";
import { sealChannelPayload } from "../main/services/machineChannelSealing";
import { machineClaimConfirmation, machineClaimConfirmed, machineJoinKeys, newMachineJoinSecret } from "../main/services/machineJoinCrypto";
import {
  hubMachineClaimSigningText, hubMachineInviteSigningText, machineServerLink, normalHubUrl, parseMachineServerLink, type HubMachineClaim, type HubMachineInvite
} from "../shared/machineJoin";
import { HubClient } from "../main/services/hubClient";
import { MachineJoinRefused, joinOwnerServer } from "../main/services/machineJoinClient";
import { machineClaimRefusal, makeMachineInvite, sealMachineEnrollment } from "../main/services/machineJoinOwner";
import { MobilePairingService } from "../main/services/mobilePairing";
import { hub } from "./test/hubPhoneFixtures";
import type { MachineDiskKeyRecord } from "../shared/machineDiskKey";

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
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, { confirmKey }), undefined);
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, { confirmKey: machineJoinKeys(newMachineJoinSecret()).confirmKey }), "bad-confirmation");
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
  await owner.putMachineInvite(made.invite, made.signature, { sealedPackage: made.sealedPackage });
  const machine = createDeviceIdentity(new Date().toISOString());
  const progress: string[] = [];
  const joining = joinOwnerServer({ start: made.link, identity: machine, name: "Alex’s\nMac Studio", platform: "linux-arm64", pollMs: 20,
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
  await assert.rejects(joinOwnerServer({ start: made.link, identity: createDeviceIdentity(new Date().toISOString()), name: "Other", platform: "linux-arm64", pollMs: 20 }),
    (error: unknown) => error instanceof MachineJoinRefused && /already used or has expired/.test(error.message));
});

test("a machine does not claim a link on a server that cannot prove the key the link names", async (t) => {
  const h = await hub(t, { hubKey: createDeviceIdentity(new Date().toISOString()) });
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const claimed = createDeviceIdentity(new Date().toISOString());
  const made = await makeMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: claimed.publicKeyDerBase64 }, ownerName: "Lena" });
  await owner.putMachineInvite(made.invite, made.signature, { sealedPackage: made.sealedPackage });
  await assert.rejects(joinOwnerServer({ start: made.link, identity: createDeviceIdentity(new Date().toISOString()), name: "VM", platform: "linux-arm64", pollMs: 20 }),
    /could not prove it is that server\. Nothing was sent to it/);
  assert.deepEqual((await owner.roster()).machineClaims, [], "nothing was claimed");
  // A link whose secret is not the one the server's package was sealed with opens nothing.
  const wrong = made.link.replace(/#.*/, `#${newMachineJoinSecret()}`);
  await assert.rejects(joinOwnerServer({ start: wrong, identity: createDeviceIdentity(new Date().toISOString()), name: "VM", platform: "linux-arm64", pollMs: 20 }), MachineJoinRefused);
});

test("a link's machine program comes only with the link, whole, and the server keeps it as long as the link or its claim", async (t) => {
  const h = await hub(t);
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const program = Buffer.alloc(900 * 1024, 7);
  program.write("the machine program", 0);
  const archive = { type: "device.event.blob" as const, blobHash: `sha256:${createHash("sha256").update(program).digest("hex")}`,
    byteLength: program.length, fragments: 3 };
  const runtime = { version: "1.0.0", digest: "a".repeat(64), archive };
  const made = await makeMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: h.owner.publicKeyDerBase64 }, ownerName: "Lena", runtime });
  // Named before it is there: the server refuses the link.
  await assert.rejects(owner.putMachineInvite(made.invite, made.signature, { sealedPackage: made.sealedPackage }), /not on the server/);
  await owner.uploadBytes(program, archive);
  await owner.putMachineInvite(made.invite, made.signature, { sealedPackage: made.sealedPackage });
  const download = (token: string) => fetch(`${h.base}/v1/machine/runtime`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  const got = await download(machineJoinKeys(parseMachineServerLink(made.link)!.secret).token);
  assert.equal(got.status, 200);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), program);
  // Another link's token, or none, gets nothing.
  assert.equal((await download(machineJoinKeys(newMachineJoinSecret()).token)).status, 410);
  assert.equal((await download("short")).status, 400);
  // Kept until the link lapses, a month once a machine claimed it.
  const pin = () => Number(execFileSync("sqlite3", [path.join(h.dir, "hub.sqlite3"),
    `select expires_at from device_event_blob_pins where blob_hash = '${archive.blobHash}' and reason = 'machine-runtime';`]).toString().trim());
  assert.equal(pin(), Date.parse(made.invite.expiresAt));
  const machine = claimFor(h, made.invite);
  const keys = machineJoinKeys(parseMachineServerLink(made.link)!.secret);
  assert.equal((await post(h, "/v1/machine/enroll", { token: keys.token, claim: machine.claim, claimSignature: machine.claimSignature,
    confirmation: machineClaimConfirmation(keys.confirmKey, machine.claim) })).status, 200);
  assert.ok(pin() > Date.now() + 29 * 24 * 60 * 60_000, "a claimed link's program stays while the machine sets up");
});

test("a release's archive is the same bytes every time and unpacks with tar as the release", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "release-"));
  const long = path.join(dir, "appSkills", "a".repeat(70), "b".repeat(60));
  await mkdir(long, { recursive: true });
  await writeFile(path.join(long, "SKILL.md"), "skill\n");
  await writeFile(path.join(dir, "accordagents-machine.cjs"), "console.log(1)\n");
  await mkdir(path.join(dir, "node_modules", "x"), { recursive: true });
  await writeFile(path.join(dir, "node_modules", "x", "index.js"), "left out\n");
  const first = gzipSync(tarOf(dir));
  assert.deepEqual(gzipSync(tarOf(dir)), first);
  const out = await mkdtemp(path.join(tmpdir(), "unpacked-"));
  execFileSync("tar", ["-xzf", "-", "-C", out], { input: first });
  assert.equal(await readFile(path.join(out, path.relative(dir, long), "SKILL.md"), "utf8"), "skill\n");
  assert.equal(await readFile(path.join(out, "accordagents-machine.cjs"), "utf8"), "console.log(1)\n");
  await assert.rejects(readFile(path.join(out, "node_modules", "x", "index.js")), "node_modules is installed on the machine");
});

test("a machine with an encrypted disk joins with its key record, and a server that answers with another record or none is refused", async (t) => {
  const hubKey = createDeviceIdentity(new Date().toISOString());
  const h = await hub(t, { hubKey });
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const record = (): MachineDiskKeyRecord => ({ generation: 1, confirmKey: randomBytes(32).toString("hex"), wrappedKey: randomBytes(32).toString("hex") });
  const link = async () => {
    const made = await makeMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: hubKey.publicKeyDerBase64 }, ownerName: "Lena" });
    await owner.putMachineInvite(made.invite, made.signature, { sealedPackage: made.sealedPackage });
    return made;
  };
  // The server keeps the very record the machine signed the hash of.
  const made = await link();
  const machine = createDeviceIdentity(new Date().toISOString());
  const joining = joinOwnerServer({ start: made.link, identity: machine, name: "VM", platform: "linux-arm64", pollMs: 20, diskKey: record() });
  await ownerAdmits(h, owner, made.confirmKey, new MobilePairingService({ getOrCreateDeviceIdentity: async () => h.owner }));
  assert.equal((await joining).hubId, "hub-phone-test");

  // A server that answers for another record, or for none, is not one the disk may start from.
  const answering = (change: (answer: Record<string, unknown>) => void): typeof fetch => async (input, init) => {
    const response = await fetch(input, init);
    if (!String(input).endsWith("/v1/machine/enroll")) return response;
    const answer = await response.json() as Record<string, unknown>;
    change(answer);
    return new Response(JSON.stringify(answer), { status: response.status, headers: { "content-type": "application/json" } });
  };
  for (const [change, refusal] of [
    [(answer: Record<string, unknown>) => { answer.diskKeyHash = "0".repeat(64); }, /keeps another disk key than this machine made/],
    [(answer: Record<string, unknown>) => { delete answer.diskKeyHash; }, /does not keep disk keys yet/]
  ] as const) {
    const other = await link();
    await assert.rejects(joinOwnerServer({
      start: other.link, identity: createDeviceIdentity(new Date().toISOString()), name: "VM", platform: "linux-arm64", pollMs: 20,
      diskKey: record(), fetchImpl: answering(change)
    }), (error: unknown) => error instanceof MachineJoinRefused && refusal.test(error.message));
  }
});
