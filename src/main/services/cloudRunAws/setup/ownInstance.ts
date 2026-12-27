import type { AwsWorkerInstanceInfo } from "../../awsWorkerLifecycle";
import type { StoredMachineInvite } from "../../settings/machines/machineInvites";
import { multipleWorkerError } from "./workerSpec";

type LaunchInvite = Pick<StoredMachineInvite, "inviteId" | "state" | "aws">;

/**
 * The instance this computer's setup goes on with, of those AWS lists by the
 * app's tag. The account can hold several: machines made on their own, or one
 * another computer launched. The saved instance is this computer's whatever
 * else is there; without it, the only one listed; of several, the one this
 * setup launched before its answer was lost. Anything else is not guessed.
 */
export function ownInstance(listed: AwsWorkerInstanceInfo[], savedInstanceId: string | undefined, invites: LaunchInvite[]): AwsWorkerInstanceInfo | undefined {
  const saved = listed.find((info) => info.instanceId === savedInstanceId);
  if (saved || listed.length <= 1) return saved ?? listed[0];
  const launched = listed.filter((info) => ownLaunchToken(info, invites) && !madeOnItsOwn(info, invites));
  if (launched.length === 1) return launched[0];
  throw multipleWorkerError(listed);
}

/** The token of the launch this computer made the instance with; undefined
 *  for another computer's, and for one set up over SSH. */
export function ownLaunchToken(info: AwsWorkerInstanceInfo, invites: LaunchInvite[]): string | undefined {
  if (info.keyName || !info.clientToken) return undefined;
  return invites.some((invite) => invite.aws?.launchToken === info.clientToken && invite.state !== "refused") ? info.clientToken : undefined;
}

/** A machine this computer made on its own, not the AWS page's instance: it
 *  is launched with its invite's id as its token. */
export function madeOnItsOwn(info: AwsWorkerInstanceInfo, invites: LaunchInvite[]): boolean {
  const token = ownLaunchToken(info, invites);
  return token !== undefined && invites.some((invite) => invite.inviteId === token);
}
