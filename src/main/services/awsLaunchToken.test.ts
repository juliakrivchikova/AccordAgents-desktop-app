import assert from "node:assert/strict";
import test from "node:test";
import type { AwsLaunchedInstance } from "./awsEc2Client";
import { launchOncePerToken, relaunchToken, SPENT_LAUNCH_TOKEN } from "./awsLaunchToken";

function steps(listed: Record<string, AwsLaunchedInstance[]>, answers: Array<string | typeof SPENT_LAUNCH_TOKEN> = ["launched"]) {
  const calls: string[] = [];
  return {
    calls,
    find: async (token: string) => { calls.push(`find ${token}`); return listed[token] ?? []; },
    earlier: async (token: string, instance: AwsLaunchedInstance) => { calls.push(`earlier ${token} ${instance.instanceId}`); return instance.instanceId; },
    launch: async (token: string | undefined) => { calls.push(`launch ${token ?? "-"}`); return answers.shift() ?? "launched"; }
  };
}

const live = (instanceId: string): AwsLaunchedInstance => ({ instanceId, accountId: "123456789012", state: "pending" });
const gone = (instanceId: string): AwsLaunchedInstance => ({ instanceId, accountId: "123456789012", state: "terminated" });

test("a launch tried again with its token goes on with the instance the earlier attempt launched", async () => {
  const run = steps({ T: [gone("i-old"), live("i-1")] });
  assert.equal(await launchOncePerToken("T", run), "i-1");
  assert.deepEqual(run.calls, ["find T", "earlier T i-1"]);
});

test("a token whose instance is gone launches with the token derived from it, looked up first", async () => {
  const derived = relaunchToken("T");
  const first = steps({ T: [gone("i-old")] });
  assert.equal(await launchOncePerToken("T", first), "launched");
  assert.deepEqual(first.calls, ["find T", `find ${derived}`, `launch ${derived}`]);
  // Its own retry arrives at the same derived token and finds that launch.
  const retry = steps({ T: [gone("i-old")], [derived]: [live("i-2")] });
  assert.equal(await launchOncePerToken("T", retry), "i-2");
});

test("a token AWS holds for a launch it no longer lists moves on to the derived one", async () => {
  const derived = relaunchToken("T");
  const run = steps({}, [SPENT_LAUNCH_TOKEN, "launched"]);
  assert.equal(await launchOncePerToken("T", run), "launched");
  assert.deepEqual(run.calls, ["find T", "launch T", `find ${derived}`, `launch ${derived}`]);
});

test("without a token nothing is looked up, and the launches give up after a few spent tokens", async () => {
  const plain = steps({});
  assert.equal(await launchOncePerToken(undefined, plain), "launched");
  assert.deepEqual(plain.calls, ["launch -"]);
  const spent = steps({}, Array(8).fill(SPENT_LAUNCH_TOKEN));
  await assert.rejects(launchOncePerToken("T", spent), /refused every launch token/);
  assert.equal(spent.calls.filter((call) => call.startsWith("launch")).length, 4);
});
