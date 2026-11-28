import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test, { type TestContext } from "node:test";
import { CloudRunDoctorService, codexAuthProbeShell, enabledCloudProviders, grokProbeShell, providersSignedInByKey } from "./cloudRunDoctor";
import { shellQuotePosix } from "./cloudRunWorkers";
import type { CloudRunSshExecRequest } from "./cloudRunDoctor";
import { isTransientSshError, runWithSshRetries } from "./sshRetry";
import { CommandError } from "./command";

function commandError(fields: { stderr?: string; exitCode?: number | null; timedOut?: boolean; message?: string }): CommandError {
  return new CommandError(fields.message ?? "command failed", {
    command: "ssh",
    args: [],
    stdout: "",
    stderr: fields.stderr ?? "",
    exitCode: fields.exitCode ?? 255,
    timedOut: fields.timedOut ?? false
  });
}

const WORKER = { host: "worker.example", user: "ubuntu", identityFile: "/tmp/key.pem" };

const FULLY_PROVISIONED = [
  "rsync=ok", "git=ok", "gh=ok", "java=ok", "node=ok", "codex=ok", "claude=ok",
  "build-essential=ok", "sudo=ok", "userns=0",
  "git-name=Dev Example", "git-email=dev@example.com", "persistent-storage=ok",
  "storage-detail=/dev/root ext4 | /dev/root ext4", "codex-auth=ok", "claude-auth=ok"
].join("\n");

function doctorWith(handler: (request: CloudRunSshExecRequest) => Promise<string>, extra = {}): {
  service: CloudRunDoctorService;
  commands: string[];
} {
  const commands: string[] = [];
  const service = new CloudRunDoctorService({
    sshExec: async (request) => {
      commands.push(request.command);
      return handler(request);
    },
    localGitIdentity: async () => ({ name: "Local Dev", email: "local@example.com" }),
    ...extra
  });
  return { service, commands };
}

test("AWS check, setup, login and recheck stay in the resolved environment", async () => {
  const calls: CloudRunSshExecRequest[] = [];
  let resolutions = 0;
  let signedIn = false;
  const service = new CloudRunDoctorService({
    environmentForWorker: async (_worker, readOnly) => {
      assert.equal(readOnly, resolutions === 0, "diagnosis only reads ownership; setup may establish it");
      resolutions += 1;
      return { profileHome: "/srv/home/profile", workerRoot: "/srv/home" };
    },
    sshExec: async request => {
      calls.push(request);
      if (request.command.includes("login --device-auth")) {
        signedIn = true;
        return "Successfully logged in";
      }
      return signedIn ? FULLY_PROVISIONED : FULLY_PROVISIONED.replace("codex-auth=ok", "codex-auth=missing");
    }
  });
  assert.equal((await service.diagnose(WORKER)).ok, false);
  assert.equal((await service.setup(WORKER)).ok, true);
  assert.equal(resolutions, 2, "one resolution per action, including setup's probes");
  assert.ok(calls.every(call => call.worker.profileHome === "/srv/home/profile"));
  assert.ok(calls.some(call => call.command.includes("login --device-auth")));
  assert.ok(calls.filter(call => call.command.includes("worker_root=")).every(call => call.command.includes("'/srv/home'")));
});

test("an explicit legacy profile does not get replaced by a new environment", async () => {
  const { service } = doctorWith(async request => {
    assert.equal(request.worker.profileHome, undefined);
    return FULLY_PROVISIONED;
  }, { environmentForWorker: async () => { throw new Error("must not reinterpret a remembered legacy profile"); } });
  assert.equal((await service.diagnose(WORKER, { profileHome: undefined })).ok, true);
});

test("Claude login stays in its resolved profile and ready requires a successful native status after the reply", async () => {
  for (const statusPass of [false, true]) {
    let signedIn = false;
    let replied = false;
    const service = new CloudRunDoctorService({
      environmentForWorker: async () => ({ profileHome: "/srv/claude-profile", workerRoot: "/srv/claude" }),
      sshExec: async request => {
        assert.equal(request.worker.profileHome, "/srv/claude-profile");
        if (request.command.includes('["auth", "login"]')) {
          request.onStdout?.("https://claude.ai/oauth/authorize?state=native-state\n");
          await new Promise<void>(resolve => request.inputStream!.once("data", chunk => {
            assert.equal(String(chunk), "code#native-state\n"); replied = true; signedIn = statusPass; resolve();
          }));
          return "Login successful.";
        }
        return signedIn ? FULLY_PROVISIONED : FULLY_PROVISIONED.replace("claude-auth=ok", "claude-auth=missing");
      }
    });
    const report = await service.setup(WORKER, p => {
      if (p.authUrl && p.authRequestId) service.submitAuthCode(p.authRequestId, "code#native-state");
    }, { requiredProviderKind: "claude-code" });
    assert.equal(replied, true); assert.equal(report.ok, statusPass);
    assert.equal(report.checks.find(check => check.id === "claude-auth")?.status, statusPass ? "pass" : "fail");
  }
});

test("provider requirements are explicit: disabled providers do not prevent readiness", async () => {
  assert.deepEqual(enabledCloudProviders([
    { kind: "codex-cli", enabled: false, label: "Codex" }, { kind: "claude-code", enabled: true, label: "Claude" },
    { kind: "gemini-cli", enabled: true, label: "Gemini" }, { kind: "anthropic", enabled: true, label: "API" }
  ]), ["claude-code"]);
  assert.deepEqual(enabledCloudProviders([]), []);
  const { service } = doctorWith(async () => FULLY_PROVISIONED.replace("claude-auth=ok", "claude-auth=missing"));
  assert.equal((await service.diagnose(WORKER, { requiredProviderKinds: ["codex-cli"] })).ok, true);
  assert.equal((await service.diagnose(WORKER, { requiredProviderKinds: ["codex-cli", "claude-code"] })).ok, false);
});

test("a failed progress save stops setup before side effects, including either native sign-in", async () => {
  for (const provider of ["codex-cli", "claude-code"] as const) {
    let opened = false;
    let authAborted = false;
    const service = new CloudRunDoctorService({
      openExternal: () => { opened = true; },
      sshExec: async request => {
        if (request.command.includes("have rsync")) {
          return FULLY_PROVISIONED.replace(`${provider === "claude-code" ? "claude" : "codex"}-auth=ok`,
            `${provider === "claude-code" ? "claude" : "codex"}-auth=missing`);
        }
        if (!request.command.includes("login --device-auth") && !request.command.includes('["auth", "login"]')) return "";
        return new Promise<string>((_resolve, reject) => {
          request.signal?.addEventListener("abort", () => { authAborted = true; reject(new Error("aborted")); });
          request.onStdout?.(provider === "claude-code" ? "https://claude.com/cai/oauth/authorize?state=one\n"
            : "https://auth.openai.com/codex/device\nABCD-EFGH\n");
        });
      }
    });
    const publish = async (p: { authUrl?: string }): Promise<void> => { if (p.authUrl) throw new Error("save failed"); };
    if (provider === "codex-cli") await assert.rejects(service.setup(WORKER, publish, { requiredProviderKind: provider }), /could not save/);
    else assert.equal((await service.setup(WORKER, publish, { requiredProviderKind: provider })).ok, false);
    assert.equal(authAborted, true); assert.equal(opened, false);
  }
  let ran = false;
  const service = new CloudRunDoctorService({ sshExec: async () => { ran = true; return FULLY_PROVISIONED; } });
  await assert.rejects(service.setup(WORKER, async () => { throw new Error("save failed"); }), /save failed/);
  assert.equal(ran, false);
});

test("diagnose reports ready when every probe passes", async () => {
  const { service } = doctorWith(async () => FULLY_PROVISIONED);
  const report = await service.diagnose(WORKER);
  assert.equal(report.ok, true);
  assert.equal(report.checks.find((check) => check.id === "codex-auth")?.status, "pass");
  assert.equal(report.checks.find((check) => check.id === "userns")?.status, "pass");
  assert.match(report.checks.find((check) => check.id === "persistent-storage")?.detail ?? "", /ext4/);
});

test("the worker probe asks codex login status first and falls back to app-server account/read", async () => {
  const { service, commands } = doctorWith(async () => FULLY_PROVISIONED);
  await service.diagnose({ ...WORKER, codexPath: "/opt/codex/bin/codex" });
  const probe = commands.find((command) => command.includes("codex-auth="));
  assert.ok(probe, "the probe script must report codex-auth");
  assert.match(probe, /if codex_login="\$\(timeout -k 2 10 '\/opt\/codex\/bin\/codex' login status 2>&1\)"; then/);
  assert.match(probe, /\[ "\$codex_login" = "Not logged in" \] && codex_account_ready/);
  assert.match(probe, /'\/opt\/codex\/bin\/codex' app-server --listen stdio:\/\//);
  assert.match(probe, /"method":"account\/read","id":2,"params":\{"refreshToken":false\}/);
});

test("the codex-auth probe shell mirrors local readiness against a fake codex", { timeout: 60_000 }, async (t) => {
  if (process.platform === "win32" || spawnSync("sh", ["-c", "command -v timeout"], { encoding: "utf8" }).status !== 0) {
    t.skip("needs a POSIX shell with coreutils timeout, like the Ubuntu worker");
    return;
  }
  const cases: Array<{ mode: FakeCodexMode; expected: string; appServer: "not-started" | "eof" | "crashed" | "stuck" }> = [
    { mode: "logged-in", expected: "codex-auth=ok", appServer: "not-started" },
    { mode: "login-odd", expected: "codex-auth=missing", appServer: "not-started" },
    { mode: "login-broken", expected: "codex-auth=missing", appServer: "not-started" },
    { mode: "no-openai-auth", expected: "codex-auth=ok", appServer: "eof" },
    { mode: "account", expected: "codex-auth=ok", appServer: "eof" },
    { mode: "signed-out", expected: "codex-auth=missing", appServer: "eof" },
    { mode: "initialize-error", expected: "codex-auth=missing", appServer: "eof" },
    { mode: "error", expected: "codex-auth=missing", appServer: "eof" },
    { mode: "error-with-account", expected: "codex-auth=missing", appServer: "eof" },
    { mode: "crash", expected: "codex-auth=missing", appServer: "crashed" },
    { mode: "silent", expected: "codex-auth=missing", appServer: "eof" },
    { mode: "stuck", expected: "codex-auth=missing", appServer: "stuck" }
  ];
  for (const { mode, expected, appServer } of cases) {
    const fake = await fakeCodex(t, mode);
    const startedAt = performance.now();
    const result = await fake.runProbeShell();
    const elapsedMs = performance.now() - startedAt;

    assert.equal(result.stdout.trim(), expected, `${mode}: ${result.stderr}`);
    assert.equal(await fake.appServerOutcome(), appServer, `${mode}: app-server outcome`);
    if (appServer !== "not-started" && appServer !== "crashed") {
      // account/read is sent only after a successful initialize reply, as locally.
      assert.deepEqual(await fake.requests(), mode === "initialize-error" ? ["initialize"] : ["initialize", "account/read"], `${mode}: request order`);
    }
    if (mode === "silent") {
      // The writer gives up after the 8s budget and the server exits on EOF, well before timeout's 10s SIGTERM.
      assert.ok(elapsedMs >= 8_000 && elapsedMs < 12_000, `silent app-server must give up after 8s, took ${elapsedMs}ms`);
    } else if (mode === "stuck") {
      // A server that ignores both EOF and SIGTERM is only ended by timeout's SIGKILL escalation two seconds later.
      assert.ok(elapsedMs >= 12_000 && elapsedMs < 16_000, `stuck app-server must be killed after 10s + 2s, took ${elapsedMs}ms`);
    } else {
      assert.ok(elapsedMs < 5_000, `${mode} must settle without waiting, took ${elapsedMs}ms`);
    }
    assert.equal(await fake.appServerRunning(), false, `${mode} must leave no app-server behind`);
  }

  // A worker where mktemp cannot create the flag directory reports missing instead of hanging or lying.
  const fake = await fakeCodex(t, "no-openai-auth");
  const stubs = await mkdtemp(path.join(tmpdir(), "accordagents-fake-mktemp-"));
  t.after(() => rm(stubs, { recursive: true, force: true }));
  await writeFile(path.join(stubs, "mktemp"), "#!/bin/sh\necho 'mktemp: failed to create directory' >&2\nexit 1\n");
  await chmod(path.join(stubs, "mktemp"), 0o755);
  const noTemp = await fake.runProbeShell({ PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ""}` });
  assert.equal(noTemp.stdout.trim(), "codex-auth=missing");
  assert.equal(await fake.appServerOutcome(), "not-started");

  // Without coreutils timeout the probe fails closed instead of running an unbounded server.
  await writeFile(path.join(stubs, "timeout"), "#!/bin/sh\necho 'timeout: not found' >&2\nexit 127\n");
  await chmod(path.join(stubs, "timeout"), 0o755);
  await rm(path.join(stubs, "mktemp"));
  const noTimeout = await fake.runProbeShell({ PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ""}` });
  assert.equal(noTimeout.stdout.trim(), "codex-auth=missing");
  assert.equal(await fake.appServerOutcome(), "not-started");
});

test("diagnose fails closed when worker or Codex sessions use volatile storage", async () => {
  const volatile = FULLY_PROVISIONED
    .replace("persistent-storage=ok", "persistent-storage=missing")
    .replace("/dev/root ext4 | /dev/root ext4", "tmpfs tmpfs | tmpfs tmpfs");
  const { service, commands } = doctorWith(async () => volatile);
  const report = await service.diagnose(
    { ...WORKER, workerRoot: "~/.accordagents/remote-runs" },
    { requirePersistentStorage: true }
  );
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((check) => check.id === "persistent-storage")?.status, "fail");
  assert.match(commands[0], /findmnt/);
  assert.match(commands[0], /lsblk/);
  assert.match(commands[0], /vol\[0-9a-fA-F\]/);
  assert.match(commands[0], /CODEX_HOME/);
});

test("diagnose warns instead of blocking a manually managed SSH worker on volatile storage", async () => {
  const volatile = FULLY_PROVISIONED.replace("persistent-storage=ok", "persistent-storage=missing");
  const { service } = doctorWith(async () => volatile);
  const report = await service.diagnose(WORKER);
  assert.equal(report.ok, true);
  assert.equal(report.checks.find((check) => check.id === "persistent-storage")?.status, "warn");
});

test("diagnose treats Claude checks as optional until a Claude run requires them", async () => {
  const missingClaude = FULLY_PROVISIONED
    .replace("claude=ok", "claude=missing")
    .replace("claude-auth=ok", "claude-auth=missing");
  const { service } = doctorWith(async () => missingClaude);
  const codexReport = await service.diagnose(WORKER);
  assert.equal(codexReport.ok, true);
  assert.equal(codexReport.checks.find((check) => check.id === "claude")?.status, "warn");
  assert.equal(codexReport.checks.find((check) => check.id === "claude-auth")?.status, "warn");

  const claudeReport = await service.diagnose(WORKER, { requiredProviderKind: "claude-code" });
  assert.equal(claudeReport.ok, false);
  assert.equal(claudeReport.checks.find((check) => check.id === "claude")?.status, "fail");
  assert.equal(claudeReport.checks.find((check) => check.id === "claude-auth")?.status, "fail");
});

test("diagnose fails on required gaps and warns on optional gaps", async () => {
  const probe = [
    "rsync=ok", "git=ok", "gh=missing", "java=missing", "node=ok", "codex=missing",
    "build-essential=missing", "sudo=ok", "userns=1",
    "git-name=", "git-email=", "persistent-storage=ok", "codex-auth=missing"
  ].join("\n");
  const { service } = doctorWith(async () => probe);
  const report = await service.diagnose(WORKER);
  assert.equal(report.ok, false);
  const byId = new Map(report.checks.map((check) => [check.id, check.status]));
  assert.equal(byId.get("codex"), "fail");
  assert.equal(byId.get("codex-auth"), "fail");
  assert.equal(byId.get("userns"), "fail");
  assert.equal(byId.get("gh"), "warn");
  assert.equal(byId.get("java"), "warn");
  assert.equal(byId.get("build-essential"), "warn");
  assert.equal(byId.get("git-identity"), "warn");
});

test("diagnose classifies public-key failures as likely AWS key mismatches", async () => {
  const { service } = doctorWith(async () => {
    throw new Error("Permission denied (publickey).");
  });
  const report = await service.diagnose(WORKER);
  assert.equal(report.ok, false);
  assert.match(report.message, /SSH connection failed/);
  assert.match(report.message, /private key is missing or does not match/);
  assert.match(report.message, /Delete and recreate the AWS worker/);
  assert.equal(report.checks[0].id, "connect");
});

test("diagnose classifies missing identity files as likely AWS key mismatches", async () => {
  const { service } = doctorWith(async () => {
    throw new Error("Warning: Identity file /tmp/key.pem not accessible: No such file or directory.");
  });
  const report = await service.diagnose(WORKER);
  assert.equal(report.ok, false);
  assert.match(report.message, /private key is missing or does not match/);
});

test("diagnose keeps generic connection errors generic", async () => {
  const { service } = doctorWith(async () => {
    throw new Error("Connection timed out.");
  });
  const report = await service.diagnose(WORKER);
  assert.equal(report.ok, false);
  assert.match(report.message, /SSH connection failed: Connection timed out/);
  assert.doesNotMatch(report.message, /Delete and recreate/);
});

test("diagnose caps connection-check retries", async () => {
  let observedAttempts: number | undefined;
  const { service } = doctorWith(async (request) => {
    observedAttempts = request.retryAttempts;
    return FULLY_PROVISIONED;
  });

  await service.diagnose(WORKER);

  assert.equal(observedAttempts, 1);
});

test("setup installs only the missing pieces and re-diagnoses", async () => {
  let probes = 0;
  const { service, commands } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) {
      probes += 1;
      return probes === 1
        ? [
            "rsync=missing", "git=ok", "gh=missing", "java=missing", "node=ok", "codex=missing",
            "build-essential=ok", "sudo=ok", "userns=1",
            "git-name=", "git-email=", "persistent-storage=ok", "codex-auth=ok"
          ].join("\n")
        : FULLY_PROVISIONED;
    }
    return "";
  });
  const report = await service.setup(WORKER);
  const joined = commands.join("\n");
  assert.match(joined, /apt-get install -y -qq rsync gh openjdk-21-jdk/);
  assert.doesNotMatch(joined, /install -y -qq[^\n]*git\b(?![-])/);
  assert.match(joined, /npm install -g @openai\/codex/);
  assert.match(joined, /apparmor_restrict_unprivileged_userns=0/);
  assert.match(joined, /git config --global user\.name 'Local Dev'/);
  assert.equal(report.ok, true);
});

test("setup installs Claude Code for Claude-required workers and surfaces auth as a user step", async () => {
  let probes = 0;
  const progress: string[] = [];
  const { service, commands } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) {
      probes += 1;
      return probes === 1
        ? [
            "rsync=ok", "git=ok", "gh=ok", "java=ok", "node=ok", "codex=missing", "claude=missing",
            "build-essential=ok", "sudo=ok", "userns=0",
            "git-name=Dev", "git-email=dev@example.com", "persistent-storage=ok",
            "codex-auth=missing", "claude-auth=missing"
          ].join("\n")
        : FULLY_PROVISIONED
          .replace("codex=ok", "codex=missing")
          .replace("codex-auth=ok", "codex-auth=missing")
          .replace("claude-auth=ok", "claude-auth=missing");
    }
    return "";
  });

  const report = await service.setup(WORKER, (event) => {
    progress.push(`${event.stage}:${event.message}`);
  }, { requiredProviderKind: "claude-code" });
  const joined = commands.join("\n");

  assert.match(joined, /npm install -g @anthropic-ai\/claude-code/);
  assert.doesNotMatch(joined, /npm install -g @openai\/codex/);
  assert.doesNotMatch(joined, /login --device-auth/);
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((check) => check.id === "claude")?.status, "pass");
  assert.equal(report.checks.find((check) => check.id === "claude-auth")?.status, "fail");
  assert.equal(report.checks.find((check) => check.id === "codex")?.status, "warn");
  assert.equal(report.checks.find((check) => check.id === "codex-auth")?.status, "warn");
  assert.equal(progress.some((message) => message.includes("Installing the Claude Code CLI")), true);
  assert.equal(progress.some((message) => message.includes("Starting Claude sign-in")), true);
  assert.match(joined, /\["auth", "login"\]/);
});

test("setup drives codex device-auth and surfaces url + code to the user", async () => {
  const progress: Array<{ authUrl?: string; authCode?: string }> = [];
  let opened: string | undefined;
  let probes = 0;
  const { service } = doctorWith(
    async (request) => {
      if (request.command.includes("have rsync")) {
        probes += 1;
        return probes === 1
          ? [
              "rsync=ok", "git=ok", "gh=ok", "java=ok", "node=ok", "codex=ok",
              "build-essential=ok", "sudo=ok", "userns=0",
              "git-name=Dev", "git-email=dev@example.com", "persistent-storage=ok", "codex-auth=missing"
            ].join("\n")
          : FULLY_PROVISIONED;
      }
      if (request.command.includes("login --device-auth")) {
        assert.equal(request.keepAlive, "none");
        request.onStdout?.("Open \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n");
        request.onStdout?.("Enter this one-time code\n   \u001b[94mKIAK-7ETT8\u001b[0m\n");
        return "";
      }
      return "";
    },
    { openExternal: (url: string) => { opened = url; } }
  );
  await service.setup(WORKER, (event) => {
    if (event.authUrl) {
      progress.push({ authUrl: event.authUrl, authCode: event.authCode });
    }
  });
  assert.equal(opened, "https://auth.openai.com/codex/device");
  assert.equal(progress.at(-1)?.authUrl, "https://auth.openai.com/codex/device");
  assert.equal(progress.at(-1)?.authCode, "KIAK-7ETT8");
});

const NOT_SIGNED_IN = [
  "rsync=ok", "git=ok", "gh=ok", "java=ok", "node=ok", "codex=ok", "claude=ok",
  "build-essential=ok", "sudo=ok", "userns=0", "git-name=Dev", "git-email=dev@example.com",
  "persistent-storage=ok", "codex-auth=missing", "claude-auth=missing"
].join("\n");

test("an optional sign-in the User skips leaves setup going and the worker ready without that provider", async () => {
  const seen: string[] = [];
  const { service, commands } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) return NOT_SIGNED_IN;
    if (request.command.includes("login --device-auth")) {
      return new Promise((_resolve, reject) => {
        request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        request.onStdout?.("Open https://auth.openai.com/codex/device\nEnter this one-time code\n   KIAK-7ETT8\n");
      });
    }
    return "";
  });
  const report = await service.setup(WORKER, (event) => {
    seen.push(event.message);
    // Skip as soon as the code is shown.
    if (event.authCode && event.authRequestId) service.cancelAuth(event.authRequestId);
  }, { requiredProviderKinds: ["codex-cli", "claude-code"], signIn: "optional", offerSignIn: ["codex-cli"] });
  assert.ok(seen.includes("Codex sign-in skipped."));
  assert.equal(report.ok, true, "a provider not signed in does not fail the setup");
  assert.equal(report.checks.find((check) => check.id === "codex-auth")?.status, "warn");
  // Claude was not offered, so its login never started.
  assert.equal(commands.some((command) => command.includes('["auth", "login"]')), false);
  // The skipped login is ended on the instance too, by the id it carries.
  const launch = commands.find((command) => command.includes("login --device-auth")) ?? "";
  const id = launch.match(/ACCORDAGENTS_LOGIN=([0-9a-f-]+)/)?.[1];
  assert.ok(id && launch.includes("exec timeout"), "the login is bounded and carries its id");
  assert.ok(commands.some((command) => command.includes("pkill -TERM -f") && command.includes(`[A]CCORDAGENTS_LOGIN=${id}`)));
});

test("Skip works while the Codex sign-in is still starting", async () => {
  let started = 0;
  const { service } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) return NOT_SIGNED_IN;
    if (request.command.includes("login --device-auth")) { started++; return new Promise(() => undefined); }
    return "";
  });
  const seen: string[] = [];
  await service.setup(WORKER, (event) => {
    seen.push(event.message);
    if (event.authRequestId && !event.authUrl) service.cancelAuth(event.authRequestId);
  }, { requiredProviderKinds: ["codex-cli"], signIn: "optional", offerSignIn: ["codex-cli"] });
  assert.equal(started, 0, "a sign-in skipped before it started never starts");
  assert.ok(seen.includes("Codex sign-in skipped."));
});

test("a Codex sign-in that ran out on the instance says it was not approved in time", async () => {
  const seen: string[] = [];
  const { service } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) return NOT_SIGNED_IN;
    if (request.command.includes("login --device-auth")) throw commandError({ exitCode: 124, message: "ssh exited with code 124" });
    return "";
  });
  await service.setup(WORKER, (event) => { seen.push(event.message); },
    { requiredProviderKinds: ["codex-cli"], signIn: "optional", offerSignIn: ["codex-cli"] });
  assert.ok(seen.includes("Codex sign-in was not approved within 5 minutes."), seen.join(" | "));
});

test("a sign-in offered to nobody is not started, and a missing one only warns", async () => {
  const { service, commands } = doctorWith(async (request) => request.command.includes("have rsync") ? NOT_SIGNED_IN : "");
  const report = await service.setup(WORKER, undefined, { requiredProviderKinds: ["codex-cli", "claude-code"], signIn: "optional" });
  assert.equal(report.ok, true);
  assert.equal(commands.some((command) => command.includes("login --device-auth") || command.includes('["auth", "login"]')), false);
  const diagnosis = await service.diagnose(WORKER, { requiredProviderKinds: ["codex-cli", "claude-code"], signIn: "optional" });
  assert.deepEqual(Object.fromEntries(diagnosis.checks.filter((check) => check.id.endsWith("-auth")).map((check) => [check.id, check.status])),
    { "codex-auth": "warn", "claude-auth": "warn" });
  // Required as before when sign-in is not optional.
  const required = await service.diagnose(WORKER, { requiredProviderKinds: ["codex-cli"] });
  assert.equal(required.checks.find((check) => check.id === "codex-auth")?.status, "fail");
});

// What `grok login --device-auth` prints (grok 1.0.92), the colours included.
const GROK_DEVICE_AUTH_OUTPUT = [
  "", "To sign in, open this URL in your browser:", "", "  https://accounts.x.ai/oauth2/device?user_code=TJ2T-424G", "",
  "Confirm this code in your browser:", "", "  TJ2T-424G", "",
  "\u001b[90mOnly continue with a code you requested. Don't share it with anyone.\u001b[0m", "", "Waiting for authorization..."
].join("\n");

test("a Grok member's machine gets grok from its own installer, without sudo, and signs in with grok login --device-auth", async () => {
  let probes = 0;
  const progress: Array<{ stage: string; message: string; authUrl?: string; authCode?: string; authProvider?: string }> = [];
  let opened: string | undefined;
  const { service, commands } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) {
      probes += 1;
      return probes === 1
        ? NOT_SIGNED_IN.replace("sudo=ok", "sudo=missing") + "\ngrok=missing\ngrok-auth=missing"
        : NOT_SIGNED_IN + "\ngrok=ok\ngrok-auth=ok";
    }
    if (request.command.includes("login --device-auth")) {
      assert.equal(request.keepAlive, "none");
      request.onStdout?.(GROK_DEVICE_AUTH_OUTPUT);
      return "";
    }
    return "";
  }, { openExternal: (url: string) => { opened = url; } });
  const report = await service.setup(WORKER, (event) => { progress.push(event); }, { requiredProviderKind: "grok-cli" });
  const install = commands.find((command) => command.includes("x.ai/cli/install.sh"));
  assert.ok(install, commands.join("\n"));
  assert.doesNotMatch(install, /sudo/, "Grok's installer runs as the machine's user, into its profile's ~/.grok/bin");
  assert.match(install, /curl -fsSL -o "\$tmp" https:\/\/x\.ai\/cli\/install\.sh && bash "\$tmp"/);
  const login = commands.find((command) => command.includes("login --device-auth"));
  assert.ok(login);
  assert.match(login, /grok_bin="\$\(command -v grok/);
  assert.match(login, /\$HOME\/\.grok\/bin\/grok/);
  assert.match(login, /exec timeout -k 5 \d+ env ACCORDAGENTS_LOGIN=\S+ GROK_DISABLE_AUTOUPDATER=1 "\$grok_bin" login --device-auth < \/dev\/null 2>&1/);
  assert.doesNotMatch(commands.join("\n"), /npm install -g/, "Codex and Claude Code are not installed for a Grok member");
  const challenge = progress.find((event) => event.authUrl);
  assert.equal(challenge?.stage, "grok-auth");
  assert.equal(challenge?.authProvider, "grok-cli");
  assert.equal(challenge?.authUrl, "https://accounts.x.ai/oauth2/device?user_code=TJ2T-424G");
  assert.equal(challenge?.authCode, "TJ2T-424G");
  assert.equal(challenge?.message, "Approve the Grok sign-in with the device code.");
  assert.equal(opened, "https://accounts.x.ai/oauth2/device?user_code=TJ2T-424G");
  assert.ok(progress.some((event) => event.stage === "grok" && event.message === "Installing the Grok CLI…"));
  assert.ok(progress.some((event) => event.stage === "grok-auth" && event.message === "Grok sign-in completed."));
  assert.equal(report.ok, true);
  assert.equal(report.checks.find((check) => check.id === "grok-auth")?.status, "pass");
});

test("a Grok sign-in the User skips is ended on the machine and says so", async () => {
  const seen: string[] = [];
  const { service, commands } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) return NOT_SIGNED_IN + "\ngrok=ok\ngrok-auth=missing";
    if (request.command.includes("login --device-auth")) return new Promise((_resolve, reject) => {
      request.onStdout?.(GROK_DEVICE_AUTH_OUTPUT);
      request.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
    });
    return "";
  });
  await service.setup(WORKER, (event) => {
    seen.push(event.message);
    if (event.authCode) service.cancelAuth(event.authRequestId ?? "");
  }, { requiredProviderKinds: ["grok-cli"], signIn: "optional", offerSignIn: ["grok-cli"] });
  assert.ok(seen.includes("Grok sign-in skipped."), seen.join(" | "));
  assert.ok(commands.some((command) => /pkill -TERM -f '\[A\]CCORDAGENTS_LOGIN=/.test(command)), "the login left on the machine is ended by its marker");
});

test("Grok is checked only where a Grok member needs it, beside the other checks", async () => {
  const { service, commands } = doctorWith(async () => FULLY_PROVISIONED);
  const plain = await service.diagnose(WORKER);
  assert.equal(plain.ok, true, "a worker for Codex members does not need grok");
  assert.equal(plain.checks.some((check) => check.id === "grok" || check.id === "grok-auth"), false);
  assert.doesNotMatch(commands.at(-1) ?? "", /grok/, "nor asks x.ai anything");
  const offered = await service.diagnose(WORKER, { requiredProviderKinds: ["codex-cli"], signIn: "optional", offerSignIn: ["grok-cli"] });
  assert.equal(offered.checks.find((check) => check.id === "grok-auth")?.status, "warn");
  const grok = await service.diagnose(WORKER, { requiredProviderKinds: ["grok-cli"] });
  const probe = commands.at(-1) ?? "";
  // grok models runs in the background from the start and is read at the end,
  // so its wait and the Codex probe's do not add up.
  assert.ok(probe.startsWith('grok_probe="$(mktemp 2>/dev/null)" && { ( grok_bin='), probe.slice(0, 120));
  assert.match(probe, /\) > "\$grok_probe" 2>\/dev\/null & grok_probe_pid=\$!; \}; have\(\)/);
  assert.ok(probe.endsWith('if [ -n "${grok_probe_pid:-}" ]; then wait "$grok_probe_pid" 2>/dev/null; cat "$grok_probe" 2>/dev/null; fi; rm -f "${grok_probe:-}"'));
  assert.equal(grok.ok, false);
  assert.equal(grok.checks.find((check) => check.id === "grok")?.status, "fail");
  assert.equal(grok.checks.find((check) => check.id === "grok-auth")?.status, "fail");
  assert.equal(grok.checks.find((check) => check.id === "codex")?.status, "pass");
  const optional = await service.diagnose(WORKER, { requiredProviderKinds: ["grok-cli"], signIn: "optional" });
  assert.equal(optional.checks.find((check) => check.id === "grok-auth")?.status, "warn");
  assert.deepEqual(enabledCloudProviders([
    { kind: "codex-cli", enabled: true, label: "Codex" }, { kind: "gemini-cli", enabled: true, label: "Antigravity" },
    { kind: "grok-cli", enabled: true, label: "Grok" }, { kind: "claude-code", enabled: false, label: "Claude Code" }
  ] as any), ["codex-cli", "grok-cli"]);
});

test("XAI_API_KEY among the members' variables signs Grok in on the machine: no sign-in is asked", async () => {
  const { service, commands } = doctorWith(async (request) => request.command.includes("have rsync")
    ? FULLY_PROVISIONED + "\ngrok=ok\ngrok-auth=missing" : "");
  const report = await service.setup(WORKER, undefined, { requiredProviderKinds: ["grok-cli"], signedInByKey: ["grok-cli"] });
  assert.equal(report.ok, true);
  assert.equal(report.checks.find((check) => check.id === "grok-auth")?.status, "pass");
  assert.match(report.checks.find((check) => check.id === "grok-auth")?.detail ?? "", /XAI_API_KEY/);
  assert.equal(commands.some((command) => command.includes("login --device-auth")), false);
  assert.deepEqual(providersSignedInByKey([{ key: "XAI_API_KEY", enabled: true }]), ["grok-cli"]);
  assert.deepEqual(providersSignedInByKey([{ key: "XAI_API_KEY", enabled: false }, { key: "OPENAI_API_KEY", enabled: true }]), []);
});

test("the grok probe shell finds grok on PATH or in ~/.grok/bin and reads its sign-in", async (t) => {
  if (process.platform === "win32" || spawnSync("sh", ["-c", "command -v timeout"], { encoding: "utf8" }).status !== 0) {
    t.skip("needs a POSIX shell with coreutils timeout, like the Ubuntu worker");
    return;
  }
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-fake-grok-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = async (folder: string, signedIn: boolean): Promise<void> => {
    await mkdir(folder, { recursive: true });
    const said = signedIn ? "You are logged in with grok.com." : "You are not authenticated.";
    await writeFile(path.join(folder, "grok"), `#!/bin/sh\n[ "$1" = models ] || exit 2\n[ "$GROK_DISABLE_AUTOUPDATER" = 1 ] || exit 3\necho '${said}'\necho\necho 'Default model: grok-4.7'\n`);
    await chmod(path.join(folder, "grok"), 0o755);
  };
  // coreutils timeout, wherever this computer has it (/usr/bin on Ubuntu).
  const timeoutDir = path.dirname(spawnSync("sh", ["-c", "command -v timeout"], { encoding: "utf8" }).stdout.trim());
  const bare = [...new Set([timeoutDir, "/usr/bin", "/bin"])].join(":");
  const run = (home: string, pathValue: string, strict = false): string => spawnSync("bash", ["-c", `${strict ? "set -euo pipefail; " : ""}${grokProbeShell()}`], {
    encoding: "utf8", env: { HOME: home, PATH: pathValue }
  }).stdout.trim();
  // On PATH and signed in.
  await fake(path.join(dir, "onpath"), true);
  assert.equal(run(path.join(dir, "nohome"), `${path.join(dir, "onpath")}:${bare}`), "grok=ok\ngrok-auth=ok");
  assert.equal(run(path.join(dir, "nohome"), `${path.join(dir, "onpath")}:${bare}`, true), "grok=ok\ngrok-auth=ok");
  // Where the installer puts it, not on PATH, signed out.
  const home = path.join(dir, "home");
  await fake(path.join(home, ".grok", "bin"), false);
  assert.equal(run(home, bare), "grok=ok\ngrok-auth=missing");
  assert.equal(run(home, bare, true), "grok=ok\ngrok-auth=missing");
  // Nowhere (unless this computer has a grok beside its timeout).
  if (spawnSync("sh", ["-c", "command -v grok"], { env: { PATH: bare } }).status !== 0) {
    assert.equal(run(path.join(dir, "nohome"), bare), "grok=missing\ngrok-auth=missing");
    assert.equal(run(path.join(dir, "nohome"), bare, true), "grok=missing\ngrok-auth=missing");
  }
});

test("setup without sudo skips installs and reports remaining gaps", async () => {
  const { service, commands } = doctorWith(async (request) => {
    if (request.command.includes("have rsync")) {
      return [
        "rsync=missing", "git=ok", "gh=ok", "java=ok", "node=ok", "codex=ok",
        "build-essential=ok", "sudo=missing", "userns=0",
        "git-name=Dev", "git-email=dev@example.com", "persistent-storage=ok", "codex-auth=ok"
      ].join("\n");
    }
    return "";
  });
  const report = await service.setup(WORKER);
  assert.doesNotMatch(commands.join("\n"), /apt-get install/);
  assert.equal(report.checks.find((check) => check.id === "rsync")?.status, "fail");
});

test("isTransientSshError retries connection failures but not auth/command failures", () => {
  assert.equal(isTransientSshError(commandError({ stderr: "kex_exchange_identification: Connection timed out" })), true);
  assert.equal(isTransientSshError(commandError({ stderr: "ssh: connect to host x port 22: Connection refused" })), true);
  assert.equal(isTransientSshError(commandError({ timedOut: true })), true);
  assert.equal(isTransientSshError(commandError({ stderr: "client_loop: send disconnect: Broken pipe" })), true);
  // Non-transient: a real auth failure or command error must NOT be retried.
  assert.equal(isTransientSshError(commandError({ stderr: "Permission denied (publickey)." })), false);
  assert.equal(isTransientSshError(commandError({ stderr: "sudo: a password is required", exitCode: 1 })), false);
  assert.equal(isTransientSshError(new Error("boom")), false);
});

test("runWithSshRetries retries a transient failure then succeeds", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await runWithSshRetries(async () => {
    calls += 1;
    if (calls < 3) throw commandError({ stderr: "Connection timed out during banner exchange" });
    return "ok";
  }, { baseDelayMs: 1, sleep: async (ms) => { delays.push(ms); } });
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.equal(delays.length, 2);
});

test("runWithSshRetries gives up after the attempt cap and rethrows", async () => {
  let calls = 0;
  await assert.rejects(
    () => runWithSshRetries(async () => { calls += 1; throw commandError({ stderr: "banner exchange", message: "banner exchange" }); },
      { attempts: 4, sleep: async () => {} }),
    /banner exchange/
  );
  assert.equal(calls, 4);
});

test("runWithSshRetries does not retry a non-transient failure", async () => {
  let calls = 0;
  await assert.rejects(
    () => runWithSshRetries(async () => { calls += 1; throw commandError({ stderr: "Permission denied (publickey).", message: "Permission denied (publickey)." }); },
      { sleep: async () => {} }),
    /Permission denied/
  );
  assert.equal(calls, 1);
});

test("runWithSshRetries stops when the signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    () => runWithSshRetries(async () => { calls += 1; return "unreached"; }, { signal: controller.signal, sleep: async () => {} })
  );
  assert.equal(calls, 0);
});

test("runWithSshRetries can stop retrying once output is produced (device-auth safety)", async () => {
  let produced = false;
  let calls = 0;
  await assert.rejects(() => runWithSshRetries(async () => {
    calls += 1;
    if (calls === 1) throw commandError({ stderr: "banner exchange", message: "banner exchange" }); // pre-output drop -> retry
    produced = true; // second attempt emits output, then the connection dies
    throw commandError({ stderr: "banner exchange", message: "banner exchange" });
  }, { sleep: async () => {}, isTransient: (e) => !produced && isTransientSshError(e) }));
  assert.equal(calls, 2); // retried the pre-output failure once, did not retry after output
});

type FakeCodexMode = "logged-in" | "login-odd" | "login-broken" | "no-openai-auth" | "account" | "signed-out" | "initialize-error" | "error" | "error-with-account" | "crash" | "silent" | "stuck";

interface FakeCodex {
  executablePath: string;
  /** Runs the generated probe shell; a leaked server cannot hold the harness's pipes because output goes to files. */
  runProbeShell: (env?: NodeJS.ProcessEnv) => Promise<{ stdout: string; stderr: string }>;
  appServerOutcome: () => Promise<"not-started" | "eof" | "crashed" | "killed" | "stuck">;
  /** Methods of the requests the app-server received, in order. */
  requests: () => Promise<string[]>;
  appServerRunning: () => Promise<boolean>;
}

/**
 * A `codex` stand-in for the probe shell. `login status` succeeds only in
 * `logged-in` mode, exits 0 without "Logged in" in `login-odd` mode, and fails
 * with something other than "Not logged in" in `login-broken` mode.
 * `app-server --listen stdio://` records its pid and every request, uses
 * Codex's real wire framing (results id-first, errors error-first, server
 * requests id-first with a `method` key and the client's own id), answers
 * `account/read` according to the mode (never, for `silent`), exits with an
 * error before answering in `crash` mode, ignores EOF and SIGTERM in `stuck`
 * mode, and otherwise exits once stdin closes like the real server, recording
 * how it ended.
 */
const fakeCodexAppServerScript = [
  "const fs = require('node:fs');",
  "const mode = process.env.FAKE_CODEX_MODE;",
  "const outcome = (value) => fs.writeFileSync(process.env.FAKE_CODEX_OUTCOME_FILE, value);",
  "fs.writeFileSync(process.env.FAKE_CODEX_PID_FILE, String(process.pid));",
  "if (mode === 'crash') { outcome('crashed'); process.exit(3); }",
  "if (mode === 'stuck') { outcome('stuck'); setInterval(() => {}, 1000); }",
  "process.stdout.on('error', () => {});",
  "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
  "let buffer = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => {",
  "  buffer += chunk;",
  "  let lineBreak = buffer.indexOf('\\n');",
  "  while (lineBreak >= 0) {",
  "    const line = buffer.slice(0, lineBreak);",
  "    buffer = buffer.slice(lineBreak + 1);",
  "    lineBreak = buffer.indexOf('\\n');",
  "    if (!line) continue;",
  "    const request = JSON.parse(line);",
  "    fs.appendFileSync(process.env.FAKE_CODEX_REQUEST_LOG, request.method + '\\n');",
  "    send({ id: request.id, method: 'currentTime/read', params: {} });",
  "    if (request.method === 'initialize' && mode === 'initialize-error') send({ error: { code: -32600, message: 'fake initialize failure' }, id: request.id });",
  "    else if (request.method === 'initialize') send({ id: request.id, result: { userAgent: 'fake-codex' } });",
  "    else if (mode === 'no-openai-auth') send({ id: request.id, result: { account: null, requiresOpenaiAuth: false } });",
  "    else if (mode === 'account') send({ id: request.id, result: { account: { type: 'chatgpt', email: 'private@example.com' }, requiresOpenaiAuth: true } });",
  "    else if (mode === 'signed-out') send({ id: request.id, result: { account: null, requiresOpenaiAuth: true } });",
  "    else if (mode === 'error') send({ error: { code: -32000, message: 'fake account failure' }, id: request.id });",
  "    else if (mode === 'error-with-account') send({ error: { code: -32000, message: 'fake failure', data: { account: { type: 'chatgpt' }, requiresOpenaiAuth: false } }, id: request.id });",
  "  }",
  "});",
  "process.stdin.on('end', () => { if (mode === 'stuck') return; outcome('eof'); process.exit(0); });",
  "process.on('SIGTERM', () => { if (mode === 'stuck') return; outcome('killed'); process.exit(143); });"
].join("\n");

async function fakeCodex(t: TestContext, mode: FakeCodexMode): Promise<FakeCodex> {
  const root = await mkdtemp(path.join(tmpdir(), "accordagents-fake-cloud-codex-"));
  const scriptPath = path.join(root, "app-server.js");
  const pidPath = path.join(root, "app-server.pid");
  const outcomePath = path.join(root, "app-server.outcome");
  const requestLogPath = path.join(root, "app-server.requests");
  const executablePath = path.join(root, "codex");
  const pid = async (): Promise<number | undefined> => {
    const value = Number.parseInt(await readFile(pidPath, "utf8").catch(() => ""), 10);
    return Number.isInteger(value) && value > 0 ? value : undefined;
  };
  t.after(async () => {
    // A probe regression that leaks the server must fail the assertion, not outlive the test run.
    const leaked = await pid();
    if (leaked !== undefined && spawnSync("ps", ["-o", "command=", "-p", String(leaked)], { encoding: "utf8" }).stdout.includes(root)) {
      try {
        process.kill(leaked, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(scriptPath, fakeCodexAppServerScript);
  await writeFile(executablePath, [
    "#!/bin/sh",
    "if [ \"$1 $2\" = \"login status\" ]; then",
    `  case ${shellQuotePosix(mode)} in logged-in) echo 'Logged in using ChatGPT'; exit 0;; login-odd) echo 'Not logged in'; exit 0;; login-broken) echo 'error: config.toml is unreadable' >&2; exit 1;; *) echo 'Not logged in' >&2; exit 1;; esac`,
    "fi",
    "[ \"$*\" = 'app-server --listen stdio://' ] || exit 2",
    `FAKE_CODEX_MODE=${shellQuotePosix(mode)} FAKE_CODEX_PID_FILE=${shellQuotePosix(pidPath)} FAKE_CODEX_OUTCOME_FILE=${shellQuotePosix(outcomePath)} FAKE_CODEX_REQUEST_LOG=${shellQuotePosix(requestLogPath)} exec ${shellQuotePosix(process.execPath)} ${shellQuotePosix(scriptPath)}`,
    ""
  ].join("\n"));
  await chmod(executablePath, 0o755);
  return {
    executablePath,
    runProbeShell: async (env) => {
      const stdoutPath = path.join(root, "probe.stdout");
      const stderrPath = path.join(root, "probe.stderr");
      // Strict flags: a remote profile may enable them, and they must not change the verdict.
      spawnSync("sh", ["-e", "-u", "-c", `{ ${codexAuthProbeShell(executablePath)}; } >${shellQuotePosix(stdoutPath)} 2>${shellQuotePosix(stderrPath)}`], {
        stdio: "ignore",
        timeout: 20_000,
        killSignal: "SIGKILL",
        env: { ...process.env, ...env }
      });
      return {
        stdout: await readFile(stdoutPath, "utf8").catch(() => ""),
        stderr: await readFile(stderrPath, "utf8").catch(() => "")
      };
    },
    appServerOutcome: async () => {
      if ((await pid()) === undefined) {
        return "not-started";
      }
      const outcome = (await readFile(outcomePath, "utf8").catch(() => "")).trim();
      assert.ok(outcome === "eof" || outcome === "crashed" || outcome === "killed" || outcome === "stuck", `unexpected app-server outcome "${outcome}"`);
      return outcome as "eof" | "crashed" | "killed" | "stuck";
    },
    requests: async () => (await readFile(requestLogPath, "utf8").catch(() => "")).split("\n").filter(Boolean),
    appServerRunning: async () => {
      const value = await pid();
      if (value === undefined) {
        return false;
      }
      const result = spawnSync("ps", ["-o", "stat=", "-p", String(value)], { encoding: "utf8" });
      if (result.error || (result.status !== 0 && result.stderr.trim())) {
        throw new Error(`cannot inspect process ${value}: ${result.error?.message ?? result.stderr.trim()}`);
      }
      return result.status === 0 && result.stdout.trim() !== "" && !result.stdout.trim().startsWith("Z");
    }
  };
}
