import { createHash } from "node:crypto";
import type { AwsLaunchedInstance } from "./awsEc2Client";

/** What a launch answers when AWS holds its token for another launch it does
 *  not list (one terminated a while ago): that token can launch no more. */
export const SPENT_LAUNCH_TOKEN = "spent";

/** The token a launch goes on with once its own can launch no more (AWS keeps
 *  a terminated instance's token for a day): derived, so every retry of the
 *  same launch arrives at the same one. */
export function relaunchToken(token: string): string {
  return createHash("sha256").update(`accordagents:relaunch:${token}`).digest("hex");
}

export function isLiveInstance(instance: AwsLaunchedInstance): boolean {
  return instance.state !== "terminated" && instance.state !== "shutting-down";
}

/**
 * Launches at most one instance per token. A launch tried again with an
 * earlier attempt's token (its answer was lost) goes on with the instance
 * that attempt launched, when AWS lists one; a token whose instance is gone
 * moves on to the token derived from it. Without a token there is nothing
 * to look up: the launch makes its own.
 */
export async function launchOncePerToken<T>(token: string | undefined, steps: {
  find?: ((token: string) => Promise<AwsLaunchedInstance[]>) | undefined;
  earlier: (token: string, instance: AwsLaunchedInstance) => Promise<T>;
  launch: (token: string | undefined) => Promise<T | typeof SPENT_LAUNCH_TOKEN>;
}): Promise<T> {
  for (let hop = 0; hop < 4; hop += 1) {
    if (token && steps.find) {
      const found = await steps.find(token);
      const live = found.find(isLiveInstance);
      if (live) return steps.earlier(token, live);
      if (found.length > 0) {
        token = relaunchToken(token);
        continue;
      }
    }
    const launched = await steps.launch(token);
    if (launched !== SPENT_LAUNCH_TOKEN) return launched;
    if (!token) break;
    token = relaunchToken(token);
  }
  throw new Error("AWS refused every launch token of this setup. Try again later.");
}
