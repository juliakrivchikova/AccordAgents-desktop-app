import assert from "node:assert/strict";
import test from "node:test";
import type { AwsWorkerOperationSnapshot, AwsWorkerStartRequest, AwsWorkerStatus, CloudRunWorkerSetupProgress } from "../../shared/types";
import { AwsWorkerSetupService } from "./awsWorkerSetup";
import type { PreparedAwsWorker } from "./cloudRunAws";

const PROVIDER_SETTINGS = { getPublicSettings: async () => ({ providers: [
  { kind: "codex-cli", enabled: true, label: "Codex" }
] }) };

const PREPARED: PreparedAwsWorker = {
  credentials: { accessKeyId: "AKIAEXAMPLE0001XYZ", secretAccessKey: "secret", region: "us-east-1" },
  handle: {
    instanceId: "i-shared", securityGroupId: "sg-1", keyName: "", region: "us-east-1",
    instanceType: "t3.small", rootVolumeSizeGb: 8, createdAt: "2026-01-01T00:00:00.000Z", joined: true
  },
  info: { instanceId: "i-shared", state: "running", publicIp: "198.51.100.10" },
  actualSpec: { instanceId: "i-shared", region: "us-east-1", instanceType: "t3.small", rootVolumeSizeGb: 8 },
  desiredSpec: { instanceType: "t3.small", rootVolumeSizeGb: 8 },
  created: false
};

/** This computer's machine on the instance, joined and connected, set up
 *  before: a setup only asks it to install the tools. */
const JOINED = { installed: async () => true, joined: {
  pollMs: 1,
  environment: async () => ({ machineId: "m-aws", connected: true, seen: true }),
  addEnvironment: async () => { throw new Error("its environment is there"); },
  operate: async () => ({ ok: true, message: "Ready.", checks: [] }),
  signIn: async () => { throw new Error("no sign-in on a later setup"); }
} };

const ALL_PROVIDERS = { getPublicSettings: async () => ({ providers: [
  { kind: "codex-cli", enabled: true, label: "Codex" }, { kind: "claude-code", enabled: true, label: "Claude" },
  { kind: "gemini-cli", enabled: true, label: "Gemini" }
] }) };
const RUNNING_AWS = {
  prepareWorker: async () => ({ ...PREPARED }), resumePendingVolumeExpansion: async (value: PreparedAwsWorker) => value,
  hasAcceptedMismatch: async () => false, ensureJoinedRunning: async () => undefined,
  status: async () => ({ configured: true, state: "running" })
};

test("without the User's server the setup says so before anything is created or anyone is asked to sign in", async () => {
  let prepared = 0;
  const aws = { ...RUNNING_AWS, prepareWorker: async () => { prepared++; return { ...PREPARED }; } };
  const settings = { ...ALL_PROVIDERS, getAwsWorkerOperation: async () => undefined, saveAwsWorkerOperation: async () => undefined };
  const program = { installed: async () => false,
    ready: async () => { throw new Error("Set up the server first (Settings → Server): cloud machines connect through it."); } };
  const service = new AwsWorkerSetupService(aws as any, settings as any, program);
  const result = await service.start({ operationId: "no-server" });
  assert.equal(result.operation.phase, "error");
  assert.equal(prepared, 0, "no instance is created");
  assert.deepEqual(result.operation.setupSteps?.map((step) => [step.id, step.state]), [["instance", "failed"]]);
  assert.match(result.operation.message, /Set up the server first/);
  // An instance whose program is set up starts without a server check.
  const started = new AwsWorkerSetupService(aws as any,
    { ...settings, listAgentEnvironmentVariables: async () => [], getPublicSettings: async () => ({ ...(await ALL_PROVIDERS.getPublicSettings()), cloudRuns: { awsHandle: { instanceId: "i-shared" } } }) } as any,
    { ...JOINED, ready: program.ready });
  assert.equal((await started.start({ operationId: "start-only" })).operation.phase, "ready");
});

test("an interrupted setup marks its running step as not finished", async () => {
  let stored: AwsWorkerOperationSnapshot | undefined = {
    operationId: "op-cut", intent: "setup", phase: "setting-up", message: "Installing…", updatedAt: "2026-01-01T00:00:00.000Z",
    authRequestId: "req", authUrl: "https://example.com", setupSteps: [{ id: "instance", state: "done" }, { id: "tools", state: "current", detail: "Installing…" }]
  };
  const settings = { getAwsWorkerOperation: async () => stored, saveAwsWorkerOperation: async (value: AwsWorkerOperationSnapshot) => { stored = value; } };
  await new AwsWorkerSetupService({} as any, settings as any).recoverInterruptedOperation();
  assert.equal(stored?.phase, "error");
  assert.equal(stored?.authRequestId, undefined);
  assert.deepEqual(stored?.setupSteps?.map((step) => step.state), ["done", "failed"]);
});

test("explicit type downsizing asks for a decision even if larger capacity was previously accepted", async () => {
  let runs = 0;
  const aws = {
    prepareWorker: async () => ({ ...PREPARED, actualSpec: { ...PREPARED.actualSpec, instanceType: "t3.large" } }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => true,
    ensureJoinedRunning: async () => { runs++; return { host: "x" }; },
    status: async () => ({ configured: true })
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({ operationId: "downsize", intent: "resize", expectedInstanceId: "i-shared", instanceType: "t3.small", rootVolumeSizeGb: 8 });
  assert.equal(result.operation.phase, "needs-decision");
  assert.equal(result.operation.specMismatch?.actual.instanceType, "t3.large");
  assert.equal(result.operation.specMismatch?.desired.instanceType, "t3.small");
  assert.match(result.operation.message, /instance type.*differs/);
  assert.equal(runs, 0);
});

test("keeping the current size during a resize starts nothing and restores the saved size", async () => {
  let runs = 0;
  let kept: string | undefined;
  const aws = {
    prepareWorker: async () => ({ ...PREPARED, desiredSpec: { ...PREPARED.desiredSpec, instanceType: "t3.medium" } }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    keepCurrentSize: async (instanceId: string) => { kept = instanceId; return PREPARED.actualSpec; },
    acceptMismatch: async () => { throw new Error("keeping the current size must not record a mismatch acceptance"); },
    ensureJoinedRunning: async () => { runs++; return { host: "x" }; },
    status: async () => ({ configured: true, state: "stopped" })
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({
    operationId: "keep", intent: "resize", resolution: "keep", expectedInstanceId: PREPARED.info.instanceId,
    expectedDesiredSpec: { instanceType: "t3.medium", rootVolumeSizeGb: PREPARED.desiredSpec.rootVolumeSizeGb },
    instanceType: "t3.medium", rootVolumeSizeGb: PREPARED.desiredSpec.rootVolumeSizeGb
  });
  assert.equal(result.operation.phase, "ready");
  assert.match(result.operation.message, /Kept the current instance/);
  assert.equal(kept, PREPARED.info.instanceId);
  assert.equal(runs, 0, "keeping the current size must not start the instance");
});

test("an access check is read-only: a refusal becomes permission recovery and nothing is prepared or started", async () => {
  let prepares = 0;
  const refusal = Object.assign(new Error("User: arn:aws:iam::123456789012:user/accordagents-worker-abc is not authorized to perform: ec2:DescribeInstances"), { name: "UnauthorizedOperation" });
  const aws = {
    probeAccess: async () => { throw refusal; },
    prepareWorker: async () => { prepares++; return PREPARED; },
    ensureJoinedRunning: async () => { throw new Error("a check must not start the instance"); },
    status: async () => ({ configured: true, message: refusal.message })
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({ operationId: "check", intent: "check" });
  assert.equal(result.operation.phase, "error");
  assert.equal(result.operation.intent, "check");
  assert.equal(result.operation.remediation, "refresh-aws-authorization");
  assert.equal(result.operation.awsPrincipalUserName, "accordagents-worker-abc");
  assert.deepEqual(result.operation.missingAwsActions, ["ec2:DescribeInstances"]);
  assert.equal(prepares, 0);
});

test("a confirmed access check reports the instance state and starts nothing; pasted credentials are adopted first", async () => {
  const calls: string[] = [];
  const aws = {
    adoptCredentials: async (blob: string) => { calls.push(`adopt:${blob}`); },
    probeAccess: async () => { calls.push("probe"); return { configured: true, state: "stopped" }; },
    prepareWorker: async () => { throw new Error("a check must not prepare"); },
    ensureJoinedRunning: async () => { throw new Error("a check must not start"); }
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({ operationId: "check-ok", intent: "check", blob: "accord-aws-v1:new" });
  assert.equal(result.operation.phase, "ready");
  assert.match(result.operation.message, /AWS access confirmed · instance stopped/);
  assert.deepEqual(calls, ["adopt:accord-aws-v1:new", "probe"]);
  assert.equal(result.status.state, "stopped");
});

test("a check in flight is saved as running and never handed to a different request", async () => {
  const phases: string[] = [];
  let release!: (value: { configured: boolean; state: string }) => void;
  const aws = {
    probeAccess: () => new Promise<{ configured: boolean; state: string }>(resolve => { release = resolve; }),
    prepareWorker: async () => { throw new Error("must not prepare"); },
    ensureJoinedRunning: async () => { throw new Error("must not start"); }
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async (operation: AwsWorkerOperationSnapshot | undefined) => { phases.push(operation?.phase ?? "cleared"); }, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const check = service.start({ operationId: "check-live", intent: "check" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(phases, ["starting"], "the running check is persisted before AWS answers");
  await assert.rejects(service.start({ operationId: "start-now", intent: "setup" }), /still running/);
  await assert.rejects(service.start({ operationId: "check-live", intent: "setup" }), /still running/);
  await assert.rejects(service.start({ operationId: "check-live", intent: "check", blob: "different-credentials" }), /still running/);
  assert.equal(service.start({ operationId: "check-live", intent: "check" }), check, "a retry of the same request joins it");
  release({ configured: true, state: "stopped" });
  const result = await check;
  assert.equal(result.operation.phase, "ready");
  assert.deepEqual(phases, ["starting", "ready"]);
});

test("what each intent may touch: a check reads only, keep changes only the saved size, a start is the only start", async () => {
  const run = async (request: Partial<AwsWorkerStartRequest> & { operationId: string }, actual = PREPARED.actualSpec) => {
    const touched: string[] = [];
    const aws = new Proxy({}, { get: (_target, method: string) => async (...args: unknown[]) => {
      touched.push(method);
      switch (method) {
        case "probeAccess": return { configured: true, state: "stopped" };
        case "status": return { configured: true, state: "stopped", actualSpec: actual };
        case "prepareWorker": return { ...PREPARED, actualSpec: actual, desiredSpec: { instanceType: request.instanceType ?? actual.instanceType, rootVolumeSizeGb: request.rootVolumeSizeGb ?? actual.rootVolumeSizeGb } };
        case "resumePendingVolumeExpansion": return args[0];
        case "hasAcceptedMismatch": return false;
        case "ensureJoinedRunning": return { host: "x" };
        case "keepCurrentSize": return actual;
        case "adoptCredentials": case "acceptMismatch": return undefined;
        default: throw new Error(`unexpected AWS call ${method}`);
      }
    } });
    const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
    const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
    const result = await service.start({ ...request } as AwsWorkerStartRequest);
    return { touched, phase: result.operation.phase, message: result.operation.message };
  };
  const check = await run({ operationId: "c", intent: "check" });
  assert.deepEqual(check.touched, ["probeAccess"], "a check reads the instance and nothing else");
  const checkWithBlob = await run({ operationId: "cb", intent: "check", blob: "accord-aws-v1:new" });
  assert.deepEqual(checkWithBlob.touched, ["adoptCredentials", "probeAccess"]);
  const keep = await run({ operationId: "k", intent: "resize", resolution: "keep", expectedInstanceId: PREPARED.info.instanceId, instanceType: "t3.medium", rootVolumeSizeGb: PREPARED.actualSpec.rootVolumeSizeGb, expectedDesiredSpec: { instanceType: "t3.medium", rootVolumeSizeGb: PREPARED.actualSpec.rootVolumeSizeGb } });
  assert.deepEqual(keep.touched, ["keepCurrentSize", "status"]);
  assert.equal(keep.phase, "ready");
  const start = await run({ operationId: "s", intent: "setup" });
  assert.deepEqual(start.touched, ["prepareWorker", "resumePendingVolumeExpansion", "hasAcceptedMismatch", "ensureJoinedRunning", "status"]);
  assert.equal(start.phase, "ready");
  for (const intent of ["check", "resize"] as const) {
    const touched = intent === "check" ? check.touched : keep.touched;
    assert.equal(touched.includes("ensureJoinedRunning"), false, `${intent} must never start the instance`);
  }
});

test("restarting after an interrupted check keeps its intent and never resumes a launch", async () => {
  let saved: AwsWorkerOperationSnapshot = { operationId: "check-restart", intent: "check", phase: "starting", message: "Checking AWS access…", updatedAt: "2026-09-13T00:00:00Z" };
  const settings = { ...PROVIDER_SETTINGS, getAwsWorkerOperation: async () => saved, saveAwsWorkerOperation: async (next: AwsWorkerOperationSnapshot) => { saved = next; } };
  const service = new AwsWorkerSetupService({} as any, settings as any);
  await service.recoverInterruptedOperation();
  assert.equal(saved.intent, "check");
  assert.equal(saved.phase, "error");
  assert.match(saved.message, /access check was interrupted/);
  assert.doesNotMatch(saved.message, /Worker start/);
});

test("start orchestrates the exact visible phases and reaches ready", async () => {
  const saved: AwsWorkerOperationSnapshot[] = [];
  const phases: string[] = [];
  const status: AwsWorkerStatus = { configured: true, state: "running", handle: PREPARED.handle };
  const aws = {
    prepareWorker: async () => ({ ...PREPARED }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => false,
    ensureJoinedRunning: async () => ({ host: "198.51.100.10" }),
    status: async () => status
  };
  const settings = { ...PROVIDER_SETTINGS,
    saveAwsWorkerOperation: async (operation: AwsWorkerOperationSnapshot) => { saved.push(operation); },
    getAwsWorkerOperation: async () => undefined
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({ operationId: "op-1" }, (operation) => phases.push(operation.phase));
  assert.deepEqual(phases, ["starting", "waiting-running", "setting-up", "ready"]);
  assert.equal(result.operation.phase, "ready");
  assert.equal(saved.at(-1)?.phase, "ready");
});

test("undersized adopted worker stops before running until the user decides", async () => {
  let ensureCalls = 0;
  const mismatch = {
    instanceId: "i-shared",
    actual: PREPARED.actualSpec,
    desired: { instanceType: "t3.medium", rootVolumeSizeGb: 16 },
    diskTooSmall: true,
    computeTooSmall: true
  };
  const aws = {
    prepareWorker: async () => ({ ...PREPARED, mismatch }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => false,
    ensureJoinedRunning: async () => { ensureCalls += 1; return { host: "x" }; },
    status: async () => ({ configured: true })
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({ operationId: "op-2" });
  assert.equal(result.operation.phase, "needs-decision");
  assert.equal(result.operation.specMismatch?.diskTooSmall, true);
  assert.equal(ensureCalls, 0);
});

test("retry reuses the persisted provisioning token", async () => {
  let snapshot: AwsWorkerOperationSnapshot | undefined;
  let attempts = 0;
  const tokens: string[] = [];
  const aws = {
    prepareWorker: async (request: { clientToken: string }) => {
      attempts += 1;
      tokens.push(request.clientToken);
      if (attempts === 1) throw new Error("ambiguous launch response");
      return { ...PREPARED };
    },
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => false,
    ensureJoinedRunning: async () => ({ host: "198.51.100.10" }),
    status: async () => ({ configured: attempts > 1 })
  };
  const settings = { ...PROVIDER_SETTINGS,
    saveAwsWorkerOperation: async (operation: AwsWorkerOperationSnapshot) => { snapshot = operation; },
    getAwsWorkerOperation: async () => snapshot
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const first = await service.start({ operationId: "op-stable", clientToken: "token-stable" });
  assert.equal(first.operation.phase, "error");
  const second = await service.start({ operationId: "op-stable" });
  assert.equal(second.operation.phase, "ready");
  assert.deepEqual(tokens, ["token-stable", "token-stable"]);
});

test("DescribeRegions authorization denial requests an AWS authorization refresh", async () => {
  let snapshot: AwsWorkerOperationSnapshot | undefined;
  let attempts = 0;
  const tokens: string[] = [];
  const aws = {
    prepareWorker: async (request: { clientToken: string }) => {
      attempts += 1;
      tokens.push(request.clientToken);
      if (attempts === 1) {
        throw new Error("User is not authorized to perform: ec2:DescribeRegions because no identity-based policy allows the ec2:DescribeRegions action");
      }
      return { ...PREPARED };
    },
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => false,
    ensureJoinedRunning: async () => ({ host: "198.51.100.10" }),
    status: async () => ({ configured: true, state: "running" })
  };
  const settings = { ...PROVIDER_SETTINGS,
    saveAwsWorkerOperation: async (operation: AwsWorkerOperationSnapshot) => { snapshot = operation; },
    getAwsWorkerOperation: async () => snapshot
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const failed = await service.start({ operationId: "op-auth", clientToken: "token-auth" });
  assert.equal(failed.operation.phase, "error");
  assert.equal(failed.operation.remediation, "refresh-aws-authorization");
  assert.match(failed.operation.message, /ec2:DescribeRegions/);
  assert.deepEqual(failed.operation.missingAwsActions, ["ec2:DescribeRegions"]);
  const recovered = await service.start({ operationId: "op-auth" });
  assert.equal(recovered.operation.phase, "ready");
  assert.deepEqual(tokens, ["token-auth", "token-auth"]);
});

test("authorization denial records the active scoped worker IAM user", async () => {
  const aws = {
    prepareWorker: async () => {
      throw new Error("You are not authorized to perform this operation. User: arn:aws:iam::210987654321:user/accordagents-worker-pna6gbah is not authorized to perform: ec2:DescribeInstanceTypes because no identity-based policy allows the ec2:DescribeInstanceTypes action");
    },
    status: async () => ({ configured: true, state: "running" })
  };
  const settings = { ...PROVIDER_SETTINGS,
    saveAwsWorkerOperation: async () => undefined,
    getAwsWorkerOperation: async () => undefined
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);

  const failed = await service.start({ operationId: "op-active-auth" });

  assert.equal(failed.operation.remediation, "refresh-aws-authorization");
  assert.equal(failed.operation.awsPrincipalArn, "arn:aws:iam::210987654321:user/accordagents-worker-pna6gbah");
  assert.equal(failed.operation.awsPrincipalUserName, "accordagents-worker-pna6gbah");
  assert.deepEqual(failed.operation.missingAwsActions, ["ec2:DescribeInstanceTypes"]);
});

test("non-authorization setup failures do not request an AWS authorization refresh", async () => {
  const aws = {
    prepareWorker: async () => { throw new Error("EC2 capacity is unavailable"); },
    status: async () => ({ configured: false })
  };
  const settings = { ...PROVIDER_SETTINGS,
    saveAwsWorkerOperation: async () => undefined,
    getAwsWorkerOperation: async () => undefined
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const failed = await service.start({ operationId: "op-capacity" });
  assert.equal(failed.operation.remediation, undefined);
  assert.match(failed.operation.message, /capacity/);
});

test("a machine whose tools fail to install does not request an AWS authorization refresh", async () => {
  const aws = {
    prepareWorker: async () => ({ ...PREPARED }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => false,
    ensureJoinedRunning: async () => ({ host: "198.51.100.10" }),
    status: async () => ({ configured: true, state: "running" })
  };
  const program = { ...JOINED, joined: { ...JOINED.joined, operate: async () => { throw new Error("GitHub API returned 403 access denied"); } } };
  const settings = { ...PROVIDER_SETTINGS, listAgentEnvironmentVariables: async () => [],
    saveAwsWorkerOperation: async () => undefined,
    getAwsWorkerOperation: async () => undefined
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, program);
  const failed = await service.start({ operationId: "op-doctor-access" });
  assert.equal(failed.operation.phase, "error");
  assert.equal(failed.operation.remediation, undefined);
  assert.match(failed.operation.message, /403 access denied/);
});

test("mismatch resolution rejects a desired spec that differs from the displayed decision", async () => {
  const mismatch = {
    instanceId: "i-shared",
    actual: PREPARED.actualSpec,
    desired: { instanceType: "t3.medium", rootVolumeSizeGb: 16 },
    diskTooSmall: true,
    computeTooSmall: true
  };
  const aws = {
    prepareWorker: async () => ({ ...PREPARED, desiredSpec: mismatch.desired, mismatch }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    status: async () => ({ configured: true })
  };
  const settings = { ...PROVIDER_SETTINGS, saveAwsWorkerOperation: async () => undefined, getAwsWorkerOperation: async () => undefined };
  const service = new AwsWorkerSetupService(aws as any, settings as any, JOINED);
  const result = await service.start({
    operationId: "op-stale",
    resolution: "recreate",
    expectedInstanceId: "i-shared",
    expectedDesiredSpec: { instanceType: "t3.large", rootVolumeSizeGb: 32 }
  });
  assert.equal(result.operation.phase, "error");
  assert.match(result.operation.message, /required worker size changed/);
});

test("queued tool progress cannot overwrite the terminal ready snapshot", async () => {
  const saved: AwsWorkerOperationSnapshot[] = [];
  const aws = {
    prepareWorker: async () => ({ ...PREPARED }),
    resumePendingVolumeExpansion: async (prepared: PreparedAwsWorker) => prepared,
    hasAcceptedMismatch: async () => false,
    ensureJoinedRunning: async () => ({ host: "198.51.100.10" }),
    status: async () => ({ configured: true })
  };
  const program = { ...JOINED, joined: { ...JOINED.joined, operate: async (_machineId: string, _operation: unknown, progress: (value: { phase: string; message?: string }) => void) => {
    progress({ phase: "tools", message: "slow-progress" });
    progress({ phase: "tools", message: "final-progress" });
    return { ok: true, message: "Ready.", checks: [] };
  } } };
  const settings = { ...PROVIDER_SETTINGS, listAgentEnvironmentVariables: async () => [],
    saveAwsWorkerOperation: async (operation: AwsWorkerOperationSnapshot) => {
      if (operation.message === "slow-progress") await new Promise((resolve) => setTimeout(resolve, 5));
      saved.push(operation);
    },
    getAwsWorkerOperation: async () => undefined
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, program);
  await service.start({ operationId: "op-ordered" });
  assert.equal(saved.at(-1)?.phase, "ready");
  assert.deepEqual(saved.filter((item) => item.phase === "setting-up").map((item) => item.message), [
    "Setting up the tools the agents use…",
    "slow-progress",
    "final-progress"
  ]);
});

test("size Apply rejects a changed instance before provisioning or modifying anything", async () => {
  let prepares = 0;
  const aws = {
    status: async () => ({ configured: true, state: "running", actualSpec: { ...PREPARED.actualSpec, rootVolumeSizeGb: 64 } }),
    prepareWorker: async () => { prepares++; return PREPARED; }
  };
  const service = new AwsWorkerSetupService(aws as any, { getAwsWorkerOperation: async () => undefined, saveAwsWorkerOperation: async () => undefined } as any);
  const result = await service.start({ operationId: "stale-size", intent: "resize", rootVolumeSizeGb: 41, expectedInstanceId: "i-shared", expectedActualSpec: { instanceType: "t3.small", rootVolumeSizeGb: 40 } });
  assert.equal(result.operation.phase, "error");
  assert.match(result.operation.message, /instance changed/);
  assert.equal(prepares, 0);
});

test("size Apply cannot shrink the current disk even through direct IPC", async () => {
  let prepares = 0;
  const actualSpec = { ...PREPARED.actualSpec, rootVolumeSizeGb: 40 };
  const aws = {
    status: async () => ({ configured: true, state: "running", actualSpec }),
    prepareWorker: async () => { prepares++; return PREPARED; }
  };
  const service = new AwsWorkerSetupService(aws as any, { getAwsWorkerOperation: async () => undefined, saveAwsWorkerOperation: async () => undefined } as any);
  const result = await service.start({ operationId: "smaller-size", intent: "resize", rootVolumeSizeGb: 8, expectedInstanceId: "i-shared", expectedActualSpec: actualSpec });
  assert.equal(result.operation.phase, "error");
  assert.match(result.operation.message, /cannot shrink/);
  assert.equal(prepares, 0);
});

test("the first setup: this computer's machine joins, then installs the tools itself and signs in", async () => {
  const saved: AwsWorkerOperationSnapshot[] = [];
  const settings = { ...PROVIDER_SETTINGS, getAwsWorkerOperation: async () => undefined, listAgentEnvironmentVariables: async () => [],
    saveAwsWorkerOperation: async (value: AwsWorkerOperationSnapshot) => { saved.push(value); } };
  const joinedPrepared: PreparedAwsWorker = { ...PREPARED };
  const started: string[] = [];
  const aws = { ...RUNNING_AWS, prepareWorker: async () => ({ ...joinedPrepared }),
    ensureJoinedRunning: async () => { started.push("running"); } };
  // Another computer's machine is on it: this computer adds its environment,
  // whose invite the instance claims, then its machine connects.
  const environments = [{}, { pending: true }, { machineId: "m-aws" }, { machineId: "m-aws", connected: true }];
  const calls: string[] = [];
  const program = {
    installed: async () => false,
    joined: {
      pollMs: 1,
      environment: async () => environments.length > 1 ? environments.shift()! : environments[0],
      addEnvironment: async (instanceId: string) => { calls.push(`add:${instanceId}`); },
      operate: async (machineId: string, operation: unknown, onProgress: (progress: { phase: string; message?: string }) => void) => {
        calls.push(`${machineId}:${JSON.stringify(operation)}`);
        onProgress({ phase: "tools", message: "Installing Codex…" });
        return { ok: true, message: "Ready.", checks: [{ id: "codex", label: "Codex", status: "pass" }, { id: "codex-auth", label: "Codex signed in", status: "warn" }] };
      },
      signIn: async (machineId: string, provider: string, publish: (progress: CloudRunWorkerSetupProgress) => Promise<unknown> | void) => {
        calls.push(`sign-in:${machineId}:${provider}`);
        await publish({ stage: "codex-auth", message: "Enter the code on the Codex page.", authUrl: "https://auth.example/device", authCode: "ABCD-EFGH",
          authProvider: "codex-cli", authRequestId: "sign-in-1" });
        return { outcome: "completed" as const, message: "Codex sign-in completed." };
      }
    }
  };
  const service = new AwsWorkerSetupService(aws as any, settings as any, program);
  const result = await service.start({ operationId: "aws-joined" });
  assert.equal(result.operation.phase, "ready", result.operation.message);
  assert.deepEqual(started, ["running"]);
  assert.deepEqual(calls, ["add:i-shared", `m-aws:${JSON.stringify({ op: "tools.setup", scope: { providers: ["codex-cli"], signedInByKey: [] } })}`, "sign-in:m-aws:codex-cli"]);
  assert.deepEqual(result.operation.setupSteps?.map((step) => [step.id, step.state]), [["instance", "done"], ["program", "done"], ["tools", "done"], ["sign-in-codex", "done"]]);
  assert.ok(saved.some((value) => value.message === "Installing Codex…" && value.setupSteps?.find((step) => step.id === "tools")?.state === "current"));
  // The page and code are in the window while the sign-in waits, and gone after.
  assert.ok(saved.some((value) => value.authCode === "ABCD-EFGH" && value.authRequestId === "sign-in-1"
    && value.setupSteps?.find((step) => step.id === "sign-in-codex")?.state === "current"));
  assert.equal(result.operation.authUrl, undefined);
});

test("a joined instance's skipped sign-in is skipped in the steps, said in Ready, and not asked again by a retry", async () => {
  let previous: AwsWorkerOperationSnapshot | undefined;
  const settings = { ...PROVIDER_SETTINGS, getAwsWorkerOperation: async () => previous, listAgentEnvironmentVariables: async () => [],
    saveAwsWorkerOperation: async (value: AwsWorkerOperationSnapshot) => { previous = value; } };
  const aws = { ...RUNNING_AWS, prepareWorker: async () => ({ ...PREPARED, handle: { ...PREPARED.handle, keyName: "", joined: true } }),
    ensureJoinedRunning: async () => undefined };
  let signIns = 0;
  const program = { installed: async () => false, joined: {
    pollMs: 1,
    environment: async () => ({ machineId: "m-aws", connected: true, seen: false }),
    addEnvironment: async () => undefined,
    operate: async () => ({ ok: true, message: "Ready.", checks: [{ id: "codex-auth", label: "Codex signed in", status: "warn" }] }),
    signIn: async () => { signIns++; return { outcome: "skipped" as const, message: "Codex sign-in skipped." }; }
  } };
  const service = new AwsWorkerSetupService(aws as any, settings as any, program);
  const first = await service.start({ operationId: "aws-joined-skip" });
  assert.equal(first.operation.phase, "ready");
  assert.match(first.operation.message, /Codex is not signed in/);
  assert.deepEqual(first.operation.setupSteps?.find((step) => step.id === "sign-in-codex")?.state, "skipped");
  const again = await service.start({ operationId: "aws-joined-skip" });
  assert.equal(again.operation.phase, "ready");
  assert.equal(signIns, 1);
});

test("a joined instance whose machine reports missing tools ends with the tools step failed and a retry", async () => {
  const settings = { ...PROVIDER_SETTINGS, getAwsWorkerOperation: async () => undefined, listAgentEnvironmentVariables: async () => [],
    saveAwsWorkerOperation: async () => undefined };
  const aws = { ...RUNNING_AWS, prepareWorker: async () => ({ ...PREPARED, handle: { ...PREPARED.handle, keyName: "", joined: true } }),
    ensureJoinedRunning: async () => undefined };
  const program = { installed: async () => true, joined: {
    pollMs: 1,
    environment: async () => ({ machineId: "m-aws", connected: true, seen: true }),
    addEnvironment: async () => { throw new Error("its environment is there"); },
    operate: async () => ({ ok: false, message: "Codex is not installed.", checks: [{ id: "codex", label: "Codex", status: "fail" }] }),
    signIn: async () => { throw new Error("no sign-in after tools that failed"); }
  } };
  const service = new AwsWorkerSetupService(aws as any, settings as any, program);
  const result = await service.start({ operationId: "aws-joined-fail" });
  assert.equal(result.operation.phase, "error");
  assert.equal(result.operation.retryable, true);
  assert.deepEqual(result.operation.setupSteps?.map((step) => [step.id, step.state, step.detail]), [
    ["instance", "done", "t3.small · 8 GiB disk · us-east-1"], ["tools", "failed", "Not ready: Codex."]
  ]);
});

test("with Codex, Claude Code and Grok on, each sign-in comes in its own step, in the order they are listed", async () => {
  const settings = { getPublicSettings: async () => ({ providers: [
    { kind: "grok-cli", enabled: true, label: "Grok" }, { kind: "claude-code", enabled: true, label: "Claude" }, { kind: "codex-cli", enabled: true, label: "Codex" }
  ] }), getAwsWorkerOperation: async () => undefined, listAgentEnvironmentVariables: async () => [], saveAwsWorkerOperation: async () => undefined };
  const asked: string[] = [];
  const program = { installed: async () => false, joined: { ...JOINED.joined,
    environment: async () => ({ machineId: "m-aws", connected: true, seen: false }),
    operate: async () => ({ ok: true, message: "Ready.", checks: [] }),
    signIn: async (_machineId: string, provider: string) => { asked.push(provider); return { outcome: "skipped" as const, message: `${provider} skipped.` }; }
  } };
  const result = await new AwsWorkerSetupService(RUNNING_AWS as any, settings as any, program).start({ operationId: "all-three" });
  assert.equal(result.operation.phase, "ready");
  assert.deepEqual(asked, ["codex-cli", "claude-code", "grok-cli"]);
  assert.deepEqual(result.operation.setupSteps?.map((step) => step.id), ["instance", "program", "tools", "sign-in-codex", "sign-in-claude", "sign-in-grok"]);
});

test("an instance this computer set up over SSH moves to the server first, then is set up through it", async () => {
  let handle: Record<string, unknown> = { ...PREPARED.handle, joined: undefined, keyName: "accordagents-worker-a" };
  const settings = { ...PROVIDER_SETTINGS, getAwsWorkerOperation: async () => undefined, listAgentEnvironmentVariables: async () => [],
    saveAwsWorkerOperation: async () => undefined,
    getPublicSettings: async () => ({ ...(await PROVIDER_SETTINGS.getPublicSettings()), cloudRuns: { awsHandle: handle } }) };
  const order: string[] = [];
  const aws = { ...RUNNING_AWS, prepareWorker: async () => ({ ...PREPARED, handle: { ...handle } }),
    ensureInstanceRunning: async () => { order.push("running"); },
    ensureJoinedRunning: async () => { order.push("joined-running"); } };
  const program = { ...JOINED, awaitMove: async (say: (message: string) => void) => {
    order.push("move");
    say("Updating the program on the cloud machine…");
    handle = { ...handle, joined: true, keyName: "" };
  } };
  const result = await new AwsWorkerSetupService(aws as any, settings as any, program).start({ operationId: "legacy" });
  assert.equal(result.operation.phase, "ready", result.operation.message);
  assert.deepEqual(order, ["running", "move", "joined-running"]);
  // A computer that cannot move it says so, and nothing reaches it over SSH.
  handle = { ...handle, joined: undefined, keyName: "accordagents-worker-a" };
  const refused = await new AwsWorkerSetupService(aws as any, settings as any, JOINED).start({ operationId: "legacy-2" });
  assert.equal(refused.operation.phase, "error");
  assert.match(refused.operation.message, /cannot move an instance set up over SSH/);
  // A move that ended without the instance switched to the server is not taken for one.
  handle = { ...handle, joined: undefined };
  const stuck = await new AwsWorkerSetupService(aws as any, settings as any, { ...JOINED, awaitMove: async () => undefined }).start({ operationId: "legacy-3" });
  assert.match(stuck.operation.message, /could not switch it to the server/);
});


test("the first setup asks what the machine gets once it joined, and goes on as a first setup with the answer", async () => {
  let previous: AwsWorkerOperationSnapshot | undefined;
  const settings = { ...PROVIDER_SETTINGS, getAwsWorkerOperation: async () => previous, listAgentEnvironmentVariables: async () => [{ key: "OPENAI_API_KEY" }],
    saveAwsWorkerOperation: async (value: AwsWorkerOperationSnapshot) => { previous = value; } };
  const calls: string[] = [];
  let sharing: { sharing: Record<string, boolean>; chosenAt?: string; projectsToCopy?: string[] } = { sharing: { claudeMd: false, agentsMd: false, skills: false, rules: false, environment: false } };
  // Its machine joined during the first run: the answer's run finds it seen.
  let seen = false;
  const program = { installed: async () => false, joined: {
    pollMs: 1,
    environment: async () => { const value = { machineId: "m-aws", connected: true, seen }; seen = true; return value; },
    addEnvironment: async () => undefined,
    operate: async (_machineId: string, operation: { op: string; scope?: { signedInByKey?: string[] } }) => {
      calls.push(`${operation.op}:${JSON.stringify(operation.scope?.signedInByKey ?? [])}`);
      return { ok: true, message: "Ready.", checks: [{ id: "codex-auth", label: "Codex signed in", status: "warn" }] };
    },
    signIn: async () => { calls.push("sign-in"); return { outcome: "completed" as const, message: "Signed in." }; },
    firstChoice: {
      sharing: async () => sharing as never,
      save: async (_machineId: string, choice: { sharing: Record<string, boolean> }) => { calls.push("save"); sharing = { sharing: choice.sharing, chosenAt: "now" }; },
      ready: async () => { calls.push("ready"); },
      copy: async (_machineId: string, projects: readonly string[]) => { calls.push(...projects.map((item) => `copy:${item}`)); return { copied: ["site"], failed: [] }; },
      copiedText: () => "Copied: site."
    }
  } };
  const service = new AwsWorkerSetupService(RUNNING_AWS as any, settings as any, program);
  const asked = await service.start({ operationId: "aws-first" });
  assert.equal(asked.operation.phase, "needs-decision");
  assert.deepEqual(asked.operation.machineChoice, { machineId: "m-aws" });
  assert.deepEqual(calls, [], "nothing is set up before the choice");
  // Put off, then Start again without an answer: asked again.
  assert.equal((await service.start({ operationId: "aws-first" })).operation.phase, "needs-decision");

  const choice = { sharing: { claudeMd: true, agentsMd: true, skills: true, rules: true, plugins: true, environment: false }, projects: ["/Users/lena/site"] };
  const done = await service.start({ operationId: "aws-first", machineChoice: choice });
  assert.equal(done.operation.phase, "ready", done.operation.message);
  // Without its environment variables the machine has no keys to sign in with.
  assert.deepEqual(calls, ["save", "ready", "copy:/Users/lena/site", "tools.setup:[]", "sign-in"]);
  assert.deepEqual(done.operation.setupSteps?.map((step) => [step.id, step.state]),
    [["instance", "done"], ["program", "done"], ["sharing", "done"], ["projects", "done"], ["tools", "done"], ["sign-in-codex", "done"]]);
  assert.equal(done.operation.machineChoice, undefined);

  // The app closed during the copies: Try again goes on with what is left.
  sharing = { ...sharing, projectsToCopy: ["/Users/lena/api"] };
  calls.length = 0;
  const again = await service.start({ operationId: "aws-again" });
  assert.equal(again.operation.phase, "ready", again.operation.message);
  assert.deepEqual(calls, ["copy:/Users/lena/api", "tools.setup:[]"]);
  assert.deepEqual(again.operation.setupSteps?.map((step) => [step.id, step.state]), [["instance", "done"], ["projects", "done"], ["tools", "done"]]);
});
