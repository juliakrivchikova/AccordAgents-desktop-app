import { readFile } from "node:fs/promises";
import path from "node:path";
import { MACHINE_CLAIM_POLL_MS, type HubMachineClaimRecord } from "../../shared/machineJoin";
import type { CreateAwsMachineRequest, CreateAwsMachineResult } from "../../shared/machineLink";
import { createAwsEc2Client } from "../services/awsEc2Client";
import { UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER } from "../services/awsWorkerProvisioning";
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
 */
export async function createAwsMachine(desktopApp: DesktopApp, request: CreateAwsMachineRequest): Promise<CreateAwsMachineResult> {
  const credentials = await desktopApp.settingsService.getAwsWorkerCredentials();
  if (!credentials) throw new Error("Connect your AWS account first.");
  const name = request.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) || "AWS machine";
  const { client, hubId, owner } = await machineInviteOwner(desktopApp);
  const payload = machineRuntimePayload();
  const runtime = await machineRuntimeArchive(payload);
  const loader = await readFile(path.join(payload.dir, "accordagents-loader.cjs"), "utf8").catch(() => {
    throw new Error(`The machine loader is missing from ${payload.dir}. Build it with npm run build:machine first.`);
  });
  const made = makeAwsMachineInvite({ ...owner, runtime: runtime.offer });
  const userData = machineAwsUserData({ loader, params: made.params, name });
  await desktopApp.settingsService.saveMachineInvite({
    inviteId: made.invite.inviteId, issuedAt: made.invite.issuedAt, expiresAt: made.invite.expiresAt,
    aws: { region: credentials.region, challenge: made.challenge }
  });
  const withdraw = async (): Promise<void> => {
    await client.revokeMachineInvite(made.invite.inviteId).catch(() => undefined);
    await desktopApp.settingsService.dropMachineInvite(made.invite.inviteId).catch(() => undefined);
  };
  try {
    await putInvite(client, hubId, runtime, made.invite, made.signature, { challenge: made.challenge });
    const ec2 = createAwsEc2Client(credentials);
    const image = await ec2.resolveUbuntuImage(UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER);
    const securityGroupId = await ec2.ensureSecurityGroup(MACHINE_SECURITY_GROUP, "AccordAgents machines: no inbound");
    if (!ec2.runMachineInstance) throw new Error("This AWS client cannot launch machines.");
    const launched = await ec2.runMachineInstance({
      imageId: image.imageId, rootDeviceName: image.rootDeviceName, instanceType: request.instanceType, rootVolumeSizeGb: request.rootVolumeSizeGb,
      securityGroupId, userData, name, clientToken: made.invite.inviteId
    });
    await desktopApp.settingsService.noteAwsMachineInvite(made.invite.inviteId, launched);
    void desktopApp.debugLogService.write("machine.aws.launched", { inviteId: made.invite.inviteId, instanceId: launched.instanceId, region: credentials.region });
    // The instance claims within minutes: the roster is read often meanwhile.
    scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
    return { instanceId: launched.instanceId, inviteId: made.invite.inviteId };
  } catch (error) {
    await withdraw();
    throw error;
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
