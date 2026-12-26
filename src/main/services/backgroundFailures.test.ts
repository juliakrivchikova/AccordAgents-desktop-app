import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BACKGROUND_FAILURE_QUIET_MS, BackgroundFailureSeries, isNetworkFailure, type BackgroundFailureArea } from "./backgroundFailures";
import { HubHttpError, HubIdentityError, HubTransientError } from "./hubClient";
import { HubOpsClient } from "./hubOpsClient";
import { StorageService } from "./storage";
import { CommandError } from "./command";
import type { HubOp } from "../../shared/hubOps";

function series() {
  let now = 1_000_000;
  const reports: Array<{ area: BackgroundFailureArea; message: string; failures: number }> = [];
  const failures = new BackgroundFailureSeries({
    report: (area, error, count) => reports.push({ area, message: (error as Error).message, failures: count }),
    now: () => now
  });
  return { failures, reports, advance: (ms: number) => { now += ms; } };
}

const sqliteFailure = () => new CommandError("sqlite3 exited with code 1: database is locked (5)", {
  command: "sqlite3", args: [], stdout: "", stderr: "", exitCode: 1, timedOut: false
});

test("a failure that keeps coming back is reported once, on its third time in a row", () => {
  const { failures, reports } = series();
  failures.failed("server-feed", sqliteFailure());
  failures.failed("server-feed", sqliteFailure());
  assert.equal(reports.length, 0, "two in a row are not a series yet");
  failures.failed("server-feed", sqliteFailure());
  assert.deepEqual(reports, [{ area: "server-feed", message: "sqlite3 exited with code 1: database is locked (5)", failures: 3 }]);
  for (let index = 0; index < 50; index += 1) failures.failed("server-feed", sqliteFailure());
  assert.equal(reports.length, 1, "one report for the whole series");
});

test("a success ends the series; a new series within the hour is not reported again, after it is", () => {
  const { failures, reports, advance } = series();
  failures.failed("server-ops-send", sqliteFailure());
  failures.failed("server-ops-send", sqliteFailure());
  failures.succeeded("server-ops-send");
  failures.failed("server-ops-send", sqliteFailure());
  failures.failed("server-ops-send", sqliteFailure());
  assert.equal(reports.length, 0, "the count started again after the success");
  failures.failed("server-ops-send", sqliteFailure());
  assert.equal(reports.length, 1);
  failures.succeeded("server-ops-send");
  for (let index = 0; index < 5; index += 1) failures.failed("server-ops-send", sqliteFailure());
  assert.equal(reports.length, 1, "within the hour of the last report");
  advance(BACKGROUND_FAILURE_QUIET_MS);
  failures.failed("server-ops-send", sqliteFailure());
  assert.equal(reports.length, 2, "the same series, once the hour is over");
  // Another loop has its own count and its own hour.
  failures.failed("server-feed", sqliteFailure());
  failures.failed("server-feed", sqliteFailure());
  failures.failed("server-feed", sqliteFailure());
  assert.deepEqual(reports.map((report) => report.area), ["server-ops-send", "server-ops-send", "server-feed"]);
});

test("network trouble is never counted: no connection, no answer, a server that is not there", () => {
  const { failures, reports } = series();
  const fetchFailed = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" }) });
  const network: unknown[] = [
    new HubTransientError("The hub could not be reached: fetch failed", { cause: fetchFailed }),
    fetchFailed,
    Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), { code: "ENOTFOUND" }),
    new DOMException("The operation was aborted due to timeout", "TimeoutError"),
    new TypeError("terminated")
  ];
  for (const error of network) assert.equal(isNetworkFailure(error), true, String(error));
  for (let round = 0; round < 3; round += 1) for (const error of network) failures.failed("server-ops-send", error);
  assert.equal(reports.length, 0);
  // A server's answer and a failure on this computer are counted.
  assert.equal(isNetworkFailure(new HubHttpError(500, "The hub answered 500.")), false);
  // A server that answered but is not hers (or no longer proves it is) is a
  // lasting fault, not a lost connection.
  assert.equal(isNetworkFailure(new HubIdentityError("The server at x is no longer the one this computer was set up with.")), false);
  assert.equal(isNetworkFailure(sqliteFailure()), false);
  assert.equal(isNetworkFailure("database is locked"), false);
  failures.failed("server-ops-send", new HubHttpError(500, "The hub answered 500."));
  failures.failed("server-ops-send", network[0]);
  failures.failed("server-ops-send", new HubHttpError(500, "The hub answered 500."));
  failures.failed("server-ops-send", new HubHttpError(500, "The hub answered 500."));
  assert.deepEqual(reports.map((report) => report.message), ["The hub answered 500."]);
});

test("a report that fails never breaks the loop it watches", () => {
  const failures = new BackgroundFailureSeries({ report: () => { throw new Error("no client"); } });
  for (let index = 0; index < 4; index += 1) failures.failed("server-feed", sqliteFailure());
});

test("the server link's loops tell of every attempt: sending and reading the feed", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-background-failures-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "device.sqlite3") });
  const store = storage.hubClientOps();
  const told: string[] = [];
  let sendAnswer: "server-error" | "offline" | "ok" = "server-error";
  let feedFails = true;
  const fakeClient = {
    writeOps: async (ops: HubOp[]) => {
      if (sendAnswer === "server-error") throw new HubHttpError(500, "The hub answered 500.");
      if (sendAnswer === "offline") throw new HubTransientError("The hub could not be reached: fetch failed");
      return { results: ops.map((op, index) => ({ opId: op.opId, status: "accepted", seq: index + 1 })), head: ops.length };
    },
    feed: async (_after: number, _waitMs: number, signal?: AbortSignal) => {
      if (feedFails) throw new CommandError("sqlite3 exited with code 1: no such table: hub_client_state", { command: "sqlite3", args: [], stdout: "", stderr: "", exitCode: 1, timedOut: false });
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, 50); signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }); });
      return { entries: [], head: 0, more: false };
    }
  };
  const client = new HubOpsClient({
    store,
    cursor: { get: async () => "0", set: async () => undefined },
    client: () => fakeClient as never,
    apply: async () => undefined,
    resync: async () => 0,
    failures: {
      failed: (area, error) => told.push(`${area} failed: ${(error as Error).message}`),
      succeeded: (area) => told.push(`${area} ok`)
    },
    log: () => undefined
  });
  t.after(() => client.stop());
  const at = new Date().toISOString();
  await store.enqueue([{ opId: "op-1", kind: "message.create", conversationId: "chat-1", message: { id: "m1", role: "user", content: "hi", createdAt: at } }], at);
  client.start();
  const until = async (check: () => boolean) => {
    const started = Date.now();
    while (!check()) {
      assert.ok(Date.now() - started < 10_000, `waited for: ${told.join(" | ")}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await until(() => told.includes("server-ops-send failed: The hub answered 500.")
    && told.includes("server-feed failed: sqlite3 exited with code 1: no such table: hub_client_state"));
  sendAnswer = "offline";
  client.nudge();
  await until(() => told.includes("server-ops-send failed: The hub could not be reached: fetch failed"));
  sendAnswer = "ok";
  feedFails = false;
  client.nudge();
  client.wakeReader();
  await until(() => told.includes("server-ops-send ok") && told.includes("server-feed ok"));
});
