import { deleteGeneratedAwsWorkerKeyMaterial, resolveCurrentPublicIp } from "../../awsEc2Client";
import { AwsWorkerLifecycle, type Ec2Client } from "../../awsWorkerLifecycle";
import type { AwsWorkerCredentials } from "../../awsWorkerProvisioning";
import type { CloudRunAwsServiceOptions } from "../types";

/** Starts, stops and deletes the instance. Its idle stop is the machine's
 *  own (the program on it stops the instance), not this computer's. */
export function createWorkerLifecycle(given: {
  options: CloudRunAwsServiceOptions;
  createEc2Client: (credentials: AwsWorkerCredentials) => Ec2Client;
}): AwsWorkerLifecycle {
  const { options, createEc2Client } = given;
  return new AwsWorkerLifecycle({
    createEc2Client,
    deleteKeyMaterial: async (keyName) => (options.deleteKeyMaterial ?? deleteGeneratedAwsWorkerKeyMaterial)(keyName),
    currentPublicIp: options.currentPublicIp ?? resolveCurrentPublicIp,
    logger: options.logger
  });
}
