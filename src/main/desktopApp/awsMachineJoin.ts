import { readFile } from "node:fs/promises";
import path from "node:path";
import { MACHINE_CLAIM_POLL_MS, type HubMachineClaimRecord } from "../../shared/machineJoin";
import type { CreateAwsMachineRequest, CreateAwsMachineResult } from "../../shared/machineLink";
import { createAwsEc2Client, type AwsMachineHostInfo } from "../services/awsEc2Client";
import type { Ec2Client } from "../services/awsWorkerLifecycle";
import { machineEnvKey, machineEnvTagKeys, machineEnvTags } from "../services/machineEnvTags";
import { UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER, type AwsWorkerCredentials } from "../services/awsWorkerProvisioning";
import type { HubClient } from "../services/hubClient";
import { machineAwsUserData } from "../services/machineBootstrap";
import { checkMachineAwsProof } from "../services/machineAwsProof";
import { makeAwsMachineInvite, newMachineJoinNonce } from "../services/machineJoinOwner";
import { machineRuntimeArchive } from "../services/machineRuntimeArchive";
import type { StoredMachineInvite } from "../services/settings";
import type { DesktopApp } from "./desktopApp";
import { scheduleEnrolledPhones } from "./hubRoster";
import { machineInviteOwner, putInvite } from "./machineInvites";
import { machineRuntimePayload } from "./machines";

/** Its own group with no inbound rule: nothing reaches the machine, it only
 *  reaches out (agreement «единый механизм…», 2.2: no key pair, no port 22). */
const MACHINE_SECURITY_GROUP = "accordagents-machine-sg";


/**
 * A new AWS machine that joins the User's server by itself (agreement «единый
 * механизм обслуживания машин через сервер», 2.2, «AWS — без секрета в
 * UserData»): an invite is registered with a challenge, the instance is
 * launched with no key pair, no inbound rule and IMDSv2 required, and its
 * start-up data carries only public parameters. The instance claims the
 * invite with a proof of its identity, which this computer checks with STS
 * when it reads the claim (awsClaimProven). An invite whose launch failed is
 * withdrawn.
 *
 * Given an instance that already is another computer's machine, this
 * computer adds its own environment to it instead (the User, 2026-12-18):
 * the same invite goes in the instance's tags (machineEnvTags.ts), which the
 * instance reads from inside, and it claims it as it claims its first.
 */
export async function createAwsMachine(desktopApp: DesktopApp, request: CreateAwsMachineRequest,
  given?: AwsWorkerCredentials): Promise<CreateAwsMachineResult> {
  // The AWS page's setup launches with the keys it was just given, saved
  // only once the instance is there.
  const credentials = given ?? await desktopApp.settingsService.getAwsWorkerCredentials();
  if (!credentials) throw new Error("Connect your AWS account first.");
  const name = request.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) || "AWS machine";
  const { client, hubId, owner } = await machineInviteOwner(desktopApp);
  const ec2 = createAwsEc2Client(credentials);
  const host = request.instanceId ? await sharedMachineHost(desktopApp, ec2, request.instanceId, credentials.region) : undefined;
  const payload = machineRuntimePayload();
  const runtime = await machineRuntimeArchive(payload);
  const made = makeAwsMachineInvite({ ...owner, runtime: runtime.offer });
  const envKey = machineEnvKey(owner.identity.originId);
  const userData = host ? undefined : machineAwsUserData({ loader: await machineLoader(payload.dir, "aws"), params: made.params, name });
  await desktopApp.settingsService.saveMachineInvite({
    inviteId: made.invite.inviteId, issuedAt: made.invite.issuedAt, expiresAt: made.invite.expiresAt,
    aws: { region: credentials.region, challenge: made.challenge,
      ...(host ? { instanceId: host.instanceId, accountId: host.accountId, envTags: { key: envKey, state: "set" as const } } : {}) }
  });
  const withdraw = async (): Promise<void> => {
    await client.revokeMachineInvite(made.invite.inviteId).catch(() => undefined);
    await desktopApp.settingsService.dropMachineInvite(made.invite.inviteId).catch(() => undefined);
  };
  try {
    await putInvite(client, hubId, runtime, made.invite, made.signature, { challenge: made.challenge });
    if (host) {
      // Whatever an earlier attempt of this computer left there goes first.
      await ec2.replaceInstanceTags!(host.instanceId, machineEnvTagKeys(envKey), machineEnvTags({ params: made.params, name }));
      // It reads them once it runs: one stopping (its idle stop) is started
      // once it has stopped.
      if ((await settledState(ec2, host)) === "stopped") await ec2.startInstance(host.instanceId);
      void desktopApp.debugLogService.write("machine.aws.environment-added", { inviteId: made.invite.inviteId, instanceId: host.instanceId, region: credentials.region });
      scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
      return { instanceId: host.instanceId, inviteId: made.invite.inviteId };
    }
    const image = await ec2.resolveUbuntuImage(UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER);
    const securityGroupId = await ec2.ensureSecurityGroup(MACHINE_SECURITY_GROUP, "AccordAgents machines: no inbound");
    if (!ec2.runMachineInstance) throw new Error("This AWS client cannot launch machines.");
    const launched = await ec2.runMachineInstance({
      imageId: image.imageId, rootDeviceName: image.rootDeviceName, instanceType: request.instanceType, rootVolumeSizeGb: request.rootVolumeSizeGb,
      securityGroupId, userData: userData!, name, clientToken: made.invite.inviteId
    });
    // Without its instance here its claim is never taken: an instance this
    // computer cannot remember is not left running.
    await desktopApp.settingsService.noteAwsMachineInvite(made.invite.inviteId, launched).catch(async (error: unknown) => {
      await ec2.terminateInstance(launched.instanceId).catch(() => undefined);
      throw error;
    });
    void desktopApp.debugLogService.write("machine.aws.launched", { inviteId: made.invite.inviteId, instanceId: launched.instanceId, region: credentials.region });
    // The instance claims within minutes: the roster is read often meanwhile.
    scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
    return { instanceId: launched.instanceId, inviteId: made.invite.inviteId };
  } catch (error) {
    if (host) await ec2.replaceInstanceTags!(host.instanceId, machineEnvTagKeys(envKey), []).catch(() => undefined);
    await withdraw();
    throw error;
  }
}

/** The instance's state once it is not stopping any more (at most a few
 *  minutes). */
async function settledState(ec2: Ec2Client, host: AwsMachineHostInfo): Promise<string> {
  let state = host.state;
  for (let waited = 0; state === "stopping" && waited < STOPPING_WAIT_MS; waited += 5_000) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    state = (await ec2.describeMachineHost!(host.instanceId))?.state ?? "terminated";
  }
  if (state === "stopping") throw new Error("That instance is still stopping. Try again in a minute.");
  return state;
}

const STOPPING_WAIT_MS = 3 * 60_000;

/** The loader a new machine runs (src/machine/loader.ts), from this app's
 *  build; an AWS instance's leaves out the disk encryption it never does. */
export async function machineLoader(dir: string, kind: "link" | "aws" = "link"): Promise<string> {
  return readFile(path.join(dir, kind === "aws" ? "accordagents-loader-aws.cjs" : "accordagents-loader.cjs"), "utf8").catch(() => {
    throw new Error(`The machine loader is missing from ${dir}. Build it with npm run build:machine first.`);
  });
}

/** The instance this computer adds its environment to: one of the app's
 *  in this account and region that reads its tags, where this computer has
 *  no environment yet and is not adding one. */
async function sharedMachineHost(desktopApp: DesktopApp, ec2: Ec2Client, instanceId: string, region: string): Promise<AwsMachineHostInfo> {
  if (!ec2.describeMachineHost || !ec2.replaceInstanceTags) throw new Error("This AWS client cannot add an environment to an instance.");
  const host = await ec2.describeMachineHost(instanceId);
  if (!host) throw new Error(`There is no AccordAgents instance ${instanceId} in ${region}.`);
  if (!host.readsTags) {
    // One set up over SSH reads them once its computer moved it to the
    // server with its keys allowing that (sshCleanup.ts).
    throw new Error("That instance was set up over SSH by an earlier version of AccordAgents. It takes another computer's environment once the computer that set it up has updated AccordAgents and moved it to your server.");
  }
  const [invites, machines] = await Promise.all([desktopApp.settingsService.listMachineInvites(), desktopApp.settingsService.listMachines()]);
  for (const invite of invites.filter((item) => item.aws?.instanceId === instanceId)) {
    if (invite.state === "accepted" && machines.some((machine) => machine.id === invite.machineId)) {
      throw new Error("This computer already has its environment on that instance.");
    }
    if ((invite.state === "pending" || invite.state === "accepting") && Date.parse(invite.expiresAt) > Date.now()) {
      throw new Error("This computer is already adding its environment to that instance.");
    }
  }
  return host;
}

/**
 * Takes this computer's environment tags off the instances whose claim was
 * settled or whose invite lapsed: the instance no longer needs them (it
 * remembers which invite it set up), and an instance takes only 50 tags.
 * Tried again on the next pass until AWS took them off.
 */
export async function clearSettledAwsEnvTags(desktopApp: DesktopApp): Promise<void> {
  const invites = (await desktopApp.settingsService.listMachineInvites()).filter((invite) => invite.aws?.envTags?.state === "set" && invite.aws.instanceId &&
    (invite.state === "accepted" || invite.state === "refused" || Date.parse(invite.expiresAt) <= Date.now()));
  if (invites.length === 0) return;
  const credentials = await desktopApp.settingsService.getAwsWorkerCredentials();
  if (!credentials) return;
  for (const invite of invites) {
    const aws = invite.aws!;
    const ec2 = createAwsEc2Client({ ...credentials, region: aws.region });
    await ec2.replaceInstanceTags!(aws.instanceId!, machineEnvTagKeys(aws.envTags!.key), []).then(async () => {
      await desktopApp.settingsService.noteAwsMachineInvite(invite.inviteId, { envTags: { key: aws.envTags!.key, state: "cleared" } });
      void desktopApp.debugLogService.write("machine.aws.environment-tags-cleared", { inviteId: invite.inviteId, instanceId: aws.instanceId });
    }, async (error: unknown) => {
      // An instance that is gone has no tags left to take off.
      if ((error as { name?: unknown }).name === "InvalidInstanceID.NotFound") {
        await desktopApp.settingsService.noteAwsMachineInvite(invite.inviteId, { envTags: { key: aws.envTags!.key, state: "cleared" } });
        return;
      }
      void desktopApp.debugLogService.write("machine.aws.environment-tags-error", {
        inviteId: invite.inviteId, instanceId: aws.instanceId, message: error instanceof Error ? error.message : String(error)
      });
    });
  }
}

/**
 * Whether an AWS instance's claim proves the instance this computer launched:
 * true, "wait" (not launched yet, its proof is for an older challenge, or STS
 * did not answer), or why it is refused. A proof that aged out while this
 * computer was away gets a new challenge, saved here first.
 */
export async function awsClaimProven(desktopApp: DesktopApp, client: HubClient, invite: StoredMachineInvite, record: HubMachineClaimRecord,
  hubId: string): Promise<true | "wait" | string> {
  const aws = invite.aws;
  if (!aws?.instanceId || !aws.accountId || !record.awsProof) return "wait";
  // The server holds another challenge than the last one issued here (its
  // answer was lost): it gets this one again.
  if (record.challenge !== aws.challenge) {
    await client.setMachineChallenge(invite.inviteId, aws.challenge);
    return "wait";
  }
  if (record.awsProof.headers["x-accordagents-challenge"] !== aws.challenge) return "wait";
  const checked = await checkMachineAwsProof(record.awsProof, {
    region: aws.region, accountId: aws.accountId, instanceId: aws.instanceId, challenge: aws.challenge, hubId,
    machinePublicKeyDerBase64: record.claim.publicKeyDerBase64
  });
  void desktopApp.debugLogService.write("machine.aws.proof", { inviteId: invite.inviteId, ok: checked.ok, ...(checked.ok ? {} : { outcome: checked.outcome, reason: checked.reason }) });
  if (checked.ok) return true;
  if (checked.outcome === "unreachable") return "wait";
  if (checked.outcome === "expired") {
    const challenge = newMachineJoinNonce();
    await desktopApp.settingsService.noteAwsMachineInvite(invite.inviteId, { challenge });
    await client.setMachineChallenge(invite.inviteId, challenge);
    return "wait";
  }
  return `aws-${checked.reason}`;
}
