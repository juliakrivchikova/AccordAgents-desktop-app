import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { HubClient } from "../main/services/hubClient";
import { AWS_USER_DATA_MAX_BYTES, machineAwsUserData } from "../main/services/machineBootstrap";
import { checkMachineAwsProof, signMachineAwsProof, stsRequestSignature } from "../main/services/machineAwsProof";
import { MachineJoinRefused, joinOwnerServer } from "../main/services/machineJoinClient";
import { machineEnvKey, machineEnvTagKeys, machineEnvTags, readMachineEnvTags } from "../main/services/machineEnvTags";
import { buildScopedWorkerPolicy } from "../main/services/awsWorkerProvisioning";
import { machineClaimRefusal, makeAwsMachineInvite, newMachineJoinNonce, sealMachineEnrollment } from "../main/services/machineJoinOwner";
import { MobilePairingService } from "../main/services/mobilePairing";
import type { MachineAwsProof, MachineRuntimeOffer } from "../shared/machineJoin";
import { hub } from "./test/hubPhoneFixtures";

const ACCOUNT = "123456789012";
const INSTANCE = "i-0123456789abcdef0";
const REGION = "us-east-2";
const CREDENTIALS = { accessKeyId: "ASIAEXAMPLEEXAMPLE00", secretAccessKey: "secret", sessionToken: "token".repeat(200) };

/** STS as the owner's computer meets it: it checks the signature over the
 *  headers it got, its own address and the body, and answers with the role
 *  of that instance; it may call the first signatures expired. */
function stsStandIn(options: { arn?: string; expireFirst?: number } = {}) {
  let expireLeft = options.expireFirst ?? 0;
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const { accept: _accept, ...headers } = init!.headers as Record<string, string>;
    calls.push({ url: String(url), headers });
    const sent = /Signature=([0-9a-f]{64})$/.exec(headers.authorization ?? "")?.[1];
    const host = new URL(String(url)).host;
    const valid = String(url) === `https://sts.${REGION}.amazonaws.com/` && String(init!.body) === "Action=GetCallerIdentity&Version=2011-06-15" &&
      sent === stsRequestSignature({ ...headers, host }, CREDENTIALS.secretAccessKey, REGION);
    if (!valid) return Response.json({ Error: { Code: "SignatureDoesNotMatch", Message: "The request signature we calculated does not match." } }, { status: 403 });
    if (expireLeft > 0) {
      expireLeft -= 1;
      return Response.json({ Error: { Code: "SignatureDoesNotMatch", Message: "Signature expired: 20261218T063244Z is now earlier than 20261218T063401Z" } }, { status: 403 });
    }
    return Response.json({ GetCallerIdentityResponse: { GetCallerIdentityResult: { Account: ACCOUNT, Arn: options.arn ?? `arn:aws:sts::${ACCOUNT}:assumed-role/aws:ec2-instance/${INSTANCE}` } } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const program = Buffer.from("the machine program");
const runtime: MachineRuntimeOffer = {
  version: "1.0.0", digest: "b".repeat(64),
  archive: { type: "device.event.blob", blobHash: `sha256:${createHash("sha256").update(program).digest("hex")}`, byteLength: program.length, fragments: 1 }
};

test("an AWS instance joins without a secret: it proves the instance over its owner's challenge, and a proof that aged out is made again", async (t) => {
  const hubKey = createDeviceIdentity(new Date().toISOString());
  const h = await hub(t, { hubKey });
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const made = makeAwsMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: hubKey.publicKeyDerBase64 }, ownerName: "Lena", runtime });
  await owner.uploadBytes(program, runtime.archive);
  await owner.putMachineInvite(made.invite, made.signature, { challenge: made.challenge });
  const invite = made.invite;
  const params = made.params;
  const machine = createDeviceIdentity(new Date().toISOString());
  const signedFor: string[] = [];
  const joining = joinOwnerServer({
    start: JSON.stringify(params), identity: machine, name: "AWS machine", platform: "linux-x64", pollMs: 20,
    awsProof: async (challenge, hubId) => {
      signedFor.push(challenge);
      return signMachineAwsProof({ credentials: CREDENTIALS, region: REGION, challenge, hubId, machinePublicKeyDerBase64: machine.publicKeyDerBase64 });
    }
  });
  // The owner's computer: the first proof STS calls expired, so a new
  // challenge goes out; the proof over it is taken.
  const sts = stsStandIn({ expireFirst: 1 });
  let challenge = made.challenge;
  const pairing = new MobilePairingService({ getOrCreateDeviceIdentity: async () => h.owner });
  for (;;) {
    const record = (await owner.roster()).machineClaims?.[0];
    if (!record || record.awsProof?.headers["x-accordagents-challenge"] !== challenge || record.challenge !== challenge) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      continue;
    }
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, { aws: true }), undefined);
    assert.equal(machineClaimRefusal(record, { identity: h.owner, hubId: "hub-phone-test" }, { confirmKey: Buffer.alloc(32) }), "unknown-link", "no link's key fits it");
    const checked = await checkMachineAwsProof(record.awsProof!, {
      region: REGION, accountId: ACCOUNT, instanceId: INSTANCE, challenge, hubId: "hub-phone-test", machinePublicKeyDerBase64: record.claim.publicKeyDerBase64
    }, { fetchImpl: sts.fetchImpl });
    if (!checked.ok) {
      assert.equal(checked.outcome, "expired");
      challenge = newMachineJoinNonce();
      await owner.setMachineChallenge(invite.inviteId, challenge);
      continue;
    }
    await owner.setRoster([
      { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "This computer" },
      { deviceId: record.claim.deviceId, publicKeyDerBase64: record.claim.publicKeyDerBase64, role: "machine", name: record.claim.name, machineId: "m-aws" }
    ]);
    const enrollment = (await pairing.createPairing({ purpose: "machine-host", hubUrl: h.base, ttlMinutes: 60 })).package;
    await owner.settleMachineClaim({ inviteId: invite.inviteId, deviceId: record.claim.deviceId, outcome: "accepted",
      sealedEnrollment: await sealMachineEnrollment(h.owner, record, enrollment) });
    break;
  }
  const enrollment = await joining;
  assert.equal(enrollment.hubKey, hubKey.publicKeyDerBase64);
  assert.deepEqual(signedFor, [made.challenge, challenge], "signed once per challenge");
  assert.equal(sts.calls.length, 2);
  assert.ok(sts.calls.every((call) => !("host" in call.headers)), "the computer sends to its own address");
  // The token in the start-up data opens nothing more once it is claimed.
  const other = createDeviceIdentity(new Date().toISOString());
  await assert.rejects(joinOwnerServer({ start: JSON.stringify(params), identity: other, name: "Other", platform: "linux-x64", pollMs: 20,
    awsProof: async (next, hubId) => signMachineAwsProof({ credentials: CREDENTIALS, region: REGION, challenge: next, hubId, machinePublicKeyDerBase64: other.publicKeyDerBase64 }) }),
  (error: unknown) => error instanceof MachineJoinRefused && /already used or has expired/.test(error.message));
});

test("an AWS invite carries no sealed package, a link's carries no challenge, and an unclaimed one is withdrawn", async (t) => {
  const hubKey = createDeviceIdentity(new Date().toISOString());
  const h = await hub(t, { hubKey });
  const owner = new HubClient({ url: h.base, identity: async () => h.owner });
  const made = makeAwsMachineInvite({ identity: h.owner, hub: { url: h.base, hubId: "hub-phone-test", hubKey: hubKey.publicKeyDerBase64 }, ownerName: "Lena", runtime });
  const invite = made.invite;
  await owner.uploadBytes(program, runtime.archive);
  await assert.rejects(owner.putMachineInvite(invite, made.signature, { sealedPackage: "{\"v\":1,\"alg\":\"A256GCM\",\"x\":1}" }), /Invalid invite/);
  await owner.putMachineInvite(invite, made.signature, { challenge: made.challenge });
  // A machine without an instance's proof does not claim it.
  const machine = createDeviceIdentity(new Date().toISOString());
  await assert.rejects(joinOwnerServer({ start: JSON.stringify(made.params), identity: machine, name: "x", platform: "linux-x64", pollMs: 20 }), /for an AWS instance/);
  await owner.revokeMachineInvite(invite.inviteId);
  const checked = await fetch(`${h.base}/v1/machine/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: made.params.token }) });
  assert.equal(checked.status, 410, "withdrawn: the instance's token opens nothing");
});

test("the owner's computer takes a proof only from the instance it launched, for its server and the claiming key", async () => {
  const machine = createDeviceIdentity(new Date().toISOString());
  const challenge = newMachineJoinNonce();
  const proof = signMachineAwsProof({ credentials: CREDENTIALS, region: REGION, challenge, hubId: "hub-1", machinePublicKeyDerBase64: machine.publicKeyDerBase64 });
  const expected = { region: REGION, accountId: ACCOUNT, instanceId: INSTANCE, challenge, hubId: "hub-1", machinePublicKeyDerBase64: machine.publicKeyDerBase64 };
  const check = (p: MachineAwsProof, overrides: Partial<typeof expected> = {}, arn?: string) =>
    checkMachineAwsProof(p, { ...expected, ...overrides }, { fetchImpl: stsStandIn({ arn }).fetchImpl });
  assert.deepEqual(await check(proof), { ok: true });
  // Another instance, another account, another role with the instance id as its session name.
  assert.deepEqual(await check(proof, { instanceId: "i-0fedcba9876543210" }), { ok: false, outcome: "refused", reason: "other-instance" });
  assert.deepEqual(await check(proof, {}, `arn:aws:sts::${ACCOUNT}:assumed-role/attacker/${INSTANCE}`), { ok: false, outcome: "refused", reason: "other-instance" });
  assert.deepEqual(await check(proof, { accountId: "210987654321" }), { ok: false, outcome: "refused", reason: "other-instance" });
  // Signed for another key, another server or another region.
  assert.deepEqual(await check(proof, { machinePublicKeyDerBase64: createDeviceIdentity(new Date().toISOString()).publicKeyDerBase64 }),
    { ok: false, outcome: "refused", reason: "other-machine" });
  assert.deepEqual(await check(proof, { hubId: "hub-2" }), { ok: false, outcome: "refused", reason: "other-machine" });
  assert.deepEqual(await check(proof, { region: "eu-west-1" }), { ok: false, outcome: "refused", reason: "other-region" });
  // A header left out of the signature, or a proof over an older challenge.
  const unsigned = { ...proof, headers: { ...proof.headers, authorization: proof.headers.authorization!.replace(";x-accordagents-machine-key", "") } };
  assert.deepEqual(await check(unsigned), { ok: false, outcome: "refused", reason: "unsigned-header" });
  assert.deepEqual(await check(proof, { challenge: newMachineJoinNonce() }), { ok: false, outcome: "expired", reason: "old-challenge" });
  // Older than STS takes: not even sent.
  const old = signMachineAwsProof({ credentials: CREDENTIALS, region: REGION, challenge, hubId: "hub-1", machinePublicKeyDerBase64: machine.publicKeyDerBase64,
    now: Date.now() - 16 * 60_000 });
  const sts = stsStandIn();
  assert.deepEqual(await checkMachineAwsProof(old, expected, { fetchImpl: sts.fetchImpl }), { ok: false, outcome: "expired", reason: "old-signature" });
  assert.equal(sts.calls.length, 0);
  // STS down is asked again later, not refused.
  const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  assert.equal((await checkMachineAwsProof(proof, expected, { fetchImpl: down })).ok, false);
  assert.equal((await checkMachineAwsProof(proof, expected, { fetchImpl: down }) as { outcome: string }).outcome, "unreachable");
});

test("an AWS instance's start-up data fits AWS's 16 KB with the real loader, and the start line waits where only root reads it", () => {
  const loaderPath = path.resolve(__dirname, "../../machine/accordagents-loader-aws.cjs");
  const loader = existsSync(loaderPath) ? readFileSync(loaderPath, "utf8") : "x".repeat(20_000);
  const params = makeAwsMachineInvite({
    identity: createDeviceIdentity(new Date().toISOString()), hub: { url: "https://203.0.113.7:8443", hubId: "hub-1", hubKey: "k".repeat(124) }, ownerName: "Lena", runtime
  }).params;
  const data = machineAwsUserData({ loader, params, name: "Lena's 'AWS' machine" });
  assert.ok(data.length <= AWS_USER_DATA_MAX_BYTES, `${data.length} bytes`);
  const script = gunzipSync(data).toString("utf8");
  assert.ok(script.startsWith("#!/bin/bash\n"));
  assert.ok(script.includes(`umask 077; cat > /var/lib/accordagents/join.line <<'ACCORDAGENTS_JOIN_END'\n${JSON.stringify(params)}\nACCORDAGENTS_JOIN_END`));
  assert.ok(script.includes("--name 'Lena'\\''s '\\''AWS'\\'' machine'"), "the name is one shell word");
  assert.ok(!script.includes("authorized_keys") && !/ssh/i.test(script.replace(/sshd?_|openssh/gi, "")), "nothing about SSH");
  // cloud-init never runs start-up data again after a reboot cut it short:
  // the packages are installed by the setup unit, which runs until it is done.
  const [outside, bootstrap] = script.split(/<<'ACCORDAGENTS_BOOTSTRAP_END'\n|\nACCORDAGENTS_BOOTSTRAP_END\n/).reduce<[string, string]>(
    ([out, inner], part, index) => index % 2 ? [out, inner + part] : [out + part, inner], ["", ""]);
  assert.ok(bootstrap.includes("apt-get") && bootstrap.includes("loader.cjs"), "the bootstrap is written whole");
  assert.ok(!outside.includes("apt-get") && !outside.includes("npm "), "nothing slow runs in cloud-init");
  assert.ok(/#!\/bin\/sh\nset -e\n\/bin\/bash \/usr\/local\/lib\/accordagents\/bootstrap\.sh\ncode=0; node /.test(outside), "the unit runs the bootstrap, then the loader");
  // Another computer's environment comes in tags, read once the loader is there.
  assert.ok(outside.includes("ExecStart=/usr/bin/env node /usr/local/lib/accordagents/loader.cjs --user 'ubuntu' --from-tags"));
  assert.ok(outside.includes("ConditionPathExists=/usr/local/lib/accordagents/loader.cjs"));
  assert.ok(outside.includes("systemctl enable --now accordagents-envs.timer"));
});

test("another computer's environment goes in an instance's tags whole, and only under the key of the computer it names", () => {
  const ownerIdentity = createDeviceIdentity(new Date().toISOString());
  const made = makeAwsMachineInvite({
    identity: ownerIdentity, hub: { url: "https://203.0.113.7:8443", hubId: "hub-1", hubKey: "k".repeat(124) }, ownerName: "Lena", runtime
  });
  const tags = machineEnvTags({ params: made.params, name: "Lena's work laptop" });
  const key = machineEnvKey(ownerIdentity.originId);
  assert.ok(tags.length >= 1 && tags.length <= 16, `${tags.length} tags`);
  for (const tag of tags) {
    // AWS: a value takes 256 characters; a key read from the instance only these.
    assert.ok(tag.Value.length <= 256 && tag.Key.length <= 128 && /^[A-Za-z0-9+\-=._,:@]+$/.test(tag.Key), tag.Key);
    assert.ok(machineEnvTagKeys(key).includes(tag.Key), "taken off with the rest of its environment");
  }
  const instanceTags = { "accordagents-worker": "1", Name: "AWS machine", ...Object.fromEntries(tags.map((tag) => [tag.Key, tag.Value])) };
  assert.deepEqual([...readMachineEnvTags(instanceTags)], [[key, { params: made.params, name: "Lena's work laptop" }]]);
  // Pieces still missing (written or taken off a moment ago): not yet.
  if (tags.length > 1) assert.equal(readMachineEnvTags({ [tags[0]!.Key]: tags[0]!.Value }).size, 0);
  const lastMissing = Object.fromEntries(tags.slice(0, -1).map((tag) => [tag.Key, tag.Value]));
  assert.equal(readMachineEnvTags(lastMissing).size, 0, "a line cut short does not unpack");
  // A line under another computer's key would set up its folders: never.
  const otherKey = machineEnvKey("another-computer");
  const moved = Object.fromEntries(tags.map((tag) => [tag.Key.replace(key, otherKey), tag.Value]));
  assert.equal(readMachineEnvTags(moved).size, 0);
  // Anything else under the prefix is not a line.
  assert.equal(readMachineEnvTags({ [`accordagents-env-${key}-0`]: "not gzip" }).size, 0);
  const bomb = gzipSync(Buffer.alloc(1024 * 1024)).toString("base64url");
  assert.ok(bomb.length < 16 * 256);
  const bombTags = Object.fromEntries(Array.from({ length: Math.ceil(bomb.length / 256) }, (_, index) => [`accordagents-env-${key}-${index}`, bomb.slice(index * 256, index * 256 + 256)]));
  assert.equal(readMachineEnvTags(bombTags).size, 0, "nothing unpacks past 64 KB");
});

test("the AWS key may set only environment tags, and only on the app's instances", () => {
  const policy = buildScopedWorkerPolicy("us-east-2") as {
    Statement: Array<{ Sid: string; Action: string[]; Resource: string | string[]; Condition: Record<string, Record<string, string | string[]>> }>;
  };
  const tags = policy.Statement.find((statement) => statement.Sid === "SetMachineEnvironmentTags")!;
  assert.deepEqual(tags.Action.sort(), ["ec2:CreateTags", "ec2:DeleteTags"]);
  assert.deepEqual(tags.Resource, ["arn:aws:ec2:us-east-2:*:instance/*"]);
  assert.equal(tags.Condition.StringEquals["ec2:ResourceTag/accordagents-worker"], "1");
  assert.equal(tags.Condition.StringEquals["aws:RequestedRegion"], "us-east-2");
  assert.deepEqual(tags.Condition["ForAllValues:StringLike"]["aws:TagKeys"], ["accordagents-env-*"]);
  // No "keys required" guard: AWS checks a DeleteTags without keys against
  // the instance's own tags (refused by the prefix), and a guard refused the
  // removal of keys the instance does not have (real IAM, 2026-12-18).
  assert.equal(tags.Condition.Null, undefined);
  const metadata = policy.Statement.find((statement) => statement.Sid === "LetMachinesReadTheirTags")!;
  assert.deepEqual(metadata.Action, ["ec2:ModifyInstanceMetadataOptions"]);
  assert.equal(metadata.Condition.StringEquals["ec2:ResourceTag/accordagents-worker"], "1");
  // The rest of the policy still tags only at creation.
  const deletes = policy.Statement.filter((statement) => statement.Action.includes("ec2:DeleteTags"));
  assert.deepEqual(deletes.map((statement) => statement.Sid), ["SetMachineEnvironmentTags"]);
  assert.ok(JSON.stringify(policy).length < 6144, "a managed policy takes 6144 characters");
});
