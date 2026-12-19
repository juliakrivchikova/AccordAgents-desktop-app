import { readFile } from "node:fs/promises";
import path from "node:path";
import { MACHINE_CLAIM_POLL_MS, type HubMachineClaimRecord } from "../../shared/machineJoin";
import type { CreateAwsMachineRequest, CreateAwsMachineResult } from "../../shared/machineLink";
import { awsRefusedRequest, createAwsEc2Client, type AwsLaunchedInstance, type AwsMachineHostInfo } from "../services/awsEc2Client";
import { isLiveInstance, launchOncePerToken, SPENT_LAUNCH_TOKEN } from "../services/awsLaunchToken";
import type { Ec2Client } from "../services/awsWorkerLifecycle";
import { machineEnvKey, machineEnvTagKeys, machineEnvTags } from "../services/machineEnvTags";
import { UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER, type AwsWorkerCredentials } from "../services/awsWorkerProvisioning";
import type { HubClient } from "../services/hubClient";
import { machineAwsUserData } from "../services/machineBootstrap";
import { checkMachineAwsProof } from "../services/machineAwsProof";
import { makeAwsMachineInvite, newMachineJoinNonce } from "../services/machineJoinOwner";
import { machineRuntimeArchive } from "../services/machineRuntimeArchive";
import type { StoredMachineInvite } from "../services/settings";
import type { AwsMachineInvite } from "../services/settings/machines/machineInvites";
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
 * when it reads the claim (awsClaimProven). An invite whose launch AWS
 * refused is withdrawn; one whose launch went unanswered is kept, and its
 * instance is found by the launch's client token.
 *
 * A launch tried again with its earlier attempt's token (the AWS page's
 * setup keeps it until the instance is there) goes on with the instance
 * that attempt launched instead of launching another (launchOncePerToken).
 *
 * Given an instance that already is another computer's machine, this
 * computer adds its own environment to it instead (the User, 2026-12-18):
 * the same invite goes in the instance's tags (machineEnvTags.ts), which the
 * instance reads from inside, and it claims it as it claims its first.
 */
export async function createAwsMachine(desktopApp: DesktopApp, request: CreateAwsMachineRequest,
  given?: AwsWorkerCredentials, launch?: { clientToken: string }): Promise<CreateAwsMachineResult> {
  // The AWS page's setup launches with the keys it was just given, saved
  // only once the instance is there.
  const credentials = given ?? await desktopApp.settingsService.getAwsWorkerCredentials();
  if (!credentials) throw new Error("Connect your AWS account first.");
  const name = request.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) || "AWS machine";
  const ec2 = createAwsEc2Client(credentials);
  if (request.instanceId) return addAwsEnvironment(desktopApp, ec2, credentials, request.instanceId, name);
  return launchOncePerToken(launch?.clientToken, {
    find: ec2.findInstancesByClientToken?.bind(ec2),
    earlier: (token, instance) => launchedEarlier(desktopApp, token, instance),
    launch: (token) => launchAwsMachine(desktopApp, ec2, credentials, request, name, token, !given)
  });
}

/** One launch of a new instance with its own invite; SPENT_LAUNCH_TOKEN when
 *  AWS holds the token for a launch it does not list any more. keysSaved:
 *  this computer can look the instance up by itself when it claims. */
async function launchAwsMachine(desktopApp: DesktopApp, ec2: Ec2Client, credentials: AwsWorkerCredentials, request: CreateAwsMachineRequest,
  name: string, token: string | undefined, keysSaved: boolean): Promise<CreateAwsMachineResult | typeof SPENT_LAUNCH_TOKEN> {
  const { client, hubId, owner } = await machineInviteOwner(desktopApp);
  const payload = machineRuntimePayload();
  const runtime = await machineRuntimeArchive(payload);
  const made = makeAwsMachineInvite({ ...owner, runtime: runtime.offer });
  const clientToken = token ?? made.invite.inviteId;
  const userData = machineAwsUserData({ loader: await machineLoader(payload.dir, "aws"), params: made.params, name });
  await desktopApp.settingsService.saveMachineInvite({
    inviteId: made.invite.inviteId, issuedAt: made.invite.issuedAt, expiresAt: made.invite.expiresAt,
    aws: { region: credentials.region, challenge: made.challenge, launchToken: clientToken }
  });
  let unanswered = false;
  try {
    await putInvite(client, hubId, runtime, made.invite, made.signature, { challenge: made.challenge });
    const image = await ec2.resolveUbuntuImage(UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER);
    const securityGroupId = await ec2.ensureSecurityGroup(MACHINE_SECURITY_GROUP, "AccordAgents machines: no inbound");
    if (!ec2.runMachineInstance) throw new Error("This AWS client cannot launch machines.");
    const launched = await ec2.runMachineInstance({
      imageId: image.imageId, rootDeviceName: image.rootDeviceName, instanceType: request.instanceType, rootVolumeSizeGb: request.rootVolumeSizeGb,
      securityGroupId, userData, name, clientToken
    }).catch((error: unknown) => {
      unanswered = !awsRefusedRequest(error);
      throw error;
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
    const message = error instanceof Error ? error.message : String(error);
    if (unanswered) {
      // It may be running all the same: its invite stays for its claim,
      // which finds it by the token (awsClaimProven).
      void desktopApp.debugLogService.write("machine.aws.launch-unanswered", { inviteId: made.invite.inviteId, region: credentials.region, message });
      scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
      // The AWS page's setup saves its keys only once the instance is there:
      // until then nothing here can find it, and trying again does.
      throw new Error(keysSaved
        ? `AWS did not confirm the launch (${message}). If it went through, the instance joins your server by itself within a few minutes.`
        : `AWS did not confirm the launch (${message}). Try again: if the instance was launched, setup goes on with it instead of launching another.`);
    }
    await withdrawMachineInvite(desktopApp, client, made.invite.inviteId);
    if (token && (error as { name?: unknown }).name === "IdempotentParameterMismatch") {
      // AWS holds the token for an earlier attempt's launch: one it does
      // not list yet, or one terminated too long ago to be listed.
      const appeared = await launchAppearing(ec2, token);
      return appeared ? launchedEarlier(desktopApp, token, appeared) : SPENT_LAUNCH_TOKEN;
    }
    throw error;
  }
}

/** The instance an earlier attempt launched with this token, if AWS comes
 *  to list it within a minute. */
async function launchAppearing(ec2: Ec2Client, token: string): Promise<AwsLaunchedInstance | undefined> {
  for (let waited = 0; ec2.findInstancesByClientToken && waited <= LAUNCH_APPEARING_MS; waited += 5_000) {
    const live = (await ec2.findInstancesByClientToken(token)).find(isLiveInstance);
    if (live) return live;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  return undefined;
}

const LAUNCH_APPEARING_MS = 60_000;

/** An instance an earlier attempt launched goes on joining through the
 *  invite kept for it (the first, when a later attempt's was left too). */
async function launchedEarlier(desktopApp: DesktopApp, token: string, instance: AwsLaunchedInstance): Promise<CreateAwsMachineResult> {
  const invite = (await desktopApp.settingsService.listMachineInvites()).find((item) => item.aws?.launchToken === token && item.state !== "refused");
  if (!invite) throw new Error(`The instance ${instance.instanceId} an earlier attempt launched can no longer join your server. Delete it, then try again.`);
  if (!invite.aws!.instanceId) await desktopApp.settingsService.noteAwsMachineInvite(invite.inviteId, { instanceId: instance.instanceId, accountId: instance.accountId });
  void desktopApp.debugLogService.write("machine.aws.launch-found", { inviteId: invite.inviteId, instanceId: instance.instanceId, state: instance.state });
  scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
  return { instanceId: instance.instanceId, inviteId: invite.inviteId };
}

async function withdrawMachineInvite(desktopApp: DesktopApp, client: HubClient, inviteId: string): Promise<void> {
  await client.revokeMachineInvite(inviteId).catch(() => undefined);
  await desktopApp.settingsService.dropMachineInvite(inviteId).catch(() => undefined);
}

/** This computer's environment added to an instance that already is another
 *  computer's machine, through its tags. */
async function addAwsEnvironment(desktopApp: DesktopApp, ec2: Ec2Client, credentials: AwsWorkerCredentials, instanceId: string,
  name: string): Promise<CreateAwsMachineResult> {
  const { client, hubId, owner } = await machineInviteOwner(desktopApp);
  const host = await sharedMachineHost(desktopApp, ec2, instanceId, credentials.region);
  const runtime = await machineRuntimeArchive(machineRuntimePayload());
  const made = makeAwsMachineInvite({ ...owner, runtime: runtime.offer });
  const envKey = machineEnvKey(owner.identity.originId);
  await desktopApp.settingsService.saveMachineInvite({
    inviteId: made.invite.inviteId, issuedAt: made.invite.issuedAt, expiresAt: made.invite.expiresAt,
    aws: { region: credentials.region, challenge: made.challenge, instanceId: host.instanceId, accountId: host.accountId, envTags: { key: envKey, state: "set" } }
  });
  try {
    await putInvite(client, hubId, runtime, made.invite, made.signature, { challenge: made.challenge });
    // Whatever an earlier attempt of this computer left there goes first.
    await ec2.replaceInstanceTags!(host.instanceId, machineEnvTagKeys(envKey), machineEnvTags({ params: made.params, name }));
    // It reads them once it runs: one stopping (its idle stop) is started
    // once it has stopped.
    if ((await settledState(ec2, host)) === "stopped") await ec2.startInstance(host.instanceId);
    void desktopApp.debugLogService.write("machine.aws.environment-added", { inviteId: made.invite.inviteId, instanceId: host.instanceId, region: credentials.region });
    scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
    return { instanceId: host.instanceId, inviteId: made.invite.inviteId };
  } catch (error) {
    await ec2.replaceInstanceTags!(host.instanceId, machineEnvTagKeys(envKey), []).catch(() => undefined);
    await withdrawMachineInvite(desktopApp, client, made.invite.inviteId);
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

/** An invite whose launch went unanswered learns its instance once that
 *  instance claims it: AWS lists it by the launch's client token. */
async function launchedInstance(desktopApp: DesktopApp, inviteId: string, aws: AwsMachineInvite): Promise<AwsMachineInvite> {
  const credentials = await desktopApp.settingsService.getAwsWorkerCredentials();
  const ec2 = credentials ? createAwsEc2Client({ ...credentials, region: aws.region }) : undefined;
  const found = await ec2?.findInstancesByClientToken?.(aws.launchToken!).catch((error: unknown) => {
    void desktopApp.debugLogService.write("machine.aws.launch-lookup-error", { inviteId, message: error instanceof Error ? error.message : String(error) });
    return [];
  });
  const live = found?.find(isLiveInstance);
  if (!live) return aws;
  await desktopApp.settingsService.noteAwsMachineInvite(inviteId, { instanceId: live.instanceId, accountId: live.accountId });
  void desktopApp.debugLogService.write("machine.aws.launch-found", { inviteId, instanceId: live.instanceId, state: live.state });
  return { ...aws, instanceId: live.instanceId, accountId: live.accountId };
}

/**
 * Whether an AWS instance's claim proves the instance this computer launched:
 * that instance (found by the launch's token when its answer was lost),
 * "wait" (not launched yet, its proof is for an older challenge, or STS did
 * not answer), or why it is refused. A proof that aged out while this
 * computer was away gets a new challenge, saved here first.
 */
export async function awsClaimProven(desktopApp: DesktopApp, client: HubClient, invite: StoredMachineInvite, record: HubMachineClaimRecord,
  hubId: string): Promise<{ instanceId: string } | "wait" | string> {
  if (!record.awsProof) return "wait";
  const aws = invite.aws && !invite.aws.instanceId && invite.aws.launchToken ? await launchedInstance(desktopApp, invite.inviteId, invite.aws) : invite.aws;
  if (!aws?.instanceId || !aws.accountId) return "wait";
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
  if (checked.ok) return { instanceId: aws.instanceId };
  if (checked.outcome === "unreachable") return "wait";
  if (checked.outcome === "expired") {
    const challenge = newMachineJoinNonce();
    await desktopApp.settingsService.noteAwsMachineInvite(invite.inviteId, { challenge });
    await client.setMachineChallenge(invite.inviteId, challenge);
    return "wait";
  }
  return `aws-${checked.reason}`;
}
