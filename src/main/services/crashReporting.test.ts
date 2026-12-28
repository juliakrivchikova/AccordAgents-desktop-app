import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import Module from "node:module";
import test, { mock } from "node:test";
import type { BackgroundFailureArea } from "./backgroundFailures";
import { WINDOWS_SESSION_END_DOUBT_MS, WINDOWS_SESSION_END_HOLD_MS } from "./windowsSessionEnd";

type Capture = { message?: string; exception?: { values: Array<{ value: string }> }; tags?: Record<string, unknown> };
type InitOptions = {
  integrations: (defaults: unknown[]) => unknown[];
  beforeSend: (event: Capture, hint: { originalException?: unknown }) => Capture | null;
};

const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => "1.11.24", whenReady: () => Promise.resolve() });
const sent: string[] = [];
let options: InitOptions | undefined;

function send(report: Capture): void {
  sent.push(report.message ?? report.exception?.values[0].value ?? "");
}

function capture(event: Capture, originalException?: unknown): void {
  const kept = options?.beforeSend(event, { originalException });
  if (kept) send(kept);
}

/** The part of the Electron SDK crashReporting.ts uses; helper exits are
 *  reported as its child-process integration reports them. */
const sdk = {
  IPCMode: { Protocol: 1 },
  init: (given: InitOptions) => { options = given; given.integrations([]); },
  mainProcessSessionIntegration: () => ({ name: "MainProcessSession" }),
  childProcessIntegration: ({ events }: { events: string[] }) => {
    app.on("child-process-gone", (_event, { type, reason }: { type: string; reason: string }) => {
      if (events.includes(reason)) capture({ message: `'${type}' process exited with '${reason}'` });
    });
    return { name: "ChildProcess" };
  },
  getClient: () => ({ sendEvent: send }),
  captureMessage: (message: string, extra: object) => capture({ message, ...extra }),
  captureException: (error: Error, extra: object) => capture({ exception: { values: [{ value: error.message }] }, ...extra }, error)
};

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => {
  if (request === "electron") return { app, powerMonitor: new EventEmitter() };
  if (request === "@sentry/electron/main") return sdk;
  return load(request, ...rest);
};
const { backgroundFailures, startCrashReporting } = require("./crashReporting") as typeof import("./crashReporting");
startCrashReporting("install", { teamDevice: false });

let now = 1_000_000;
performance.now = () => now;
mock.timers.enable({ apis: ["setTimeout"] });

/** Lets the reports that wait for a sign of the session's end go or be dropped. */
function doubtPasses(): void {
  now += WINDOWS_SESSION_END_DOUBT_MS;
  mock.timers.tick(WINDOWS_SESSION_END_DOUBT_MS);
}

/** Starts a test past what the one before left. */
function later(): void {
  now += WINDOWS_SESSION_END_HOLD_MS;
  sent.length = 0;
}

const helperGone = (type: string, reason: string, exitCode: number) => app.emit("child-process-gone", {}, { type, reason, exitCode });
const windowGone = (reason: string, exitCode: number) => app.emit("render-process-gone", {}, { id: 1 }, { reason, exitCode });
/** A process the app starts itself (sqlite3, a CLI), and how it ended. */
const ownProcessGone = (exitCode: number) => new ChildProcess().emit("exit", exitCode, null);
/** Each area reports at most once an hour, so a test that expects a report takes its own. */
function serverFails(area: BackgroundFailureArea): void {
  for (let attempt = 0; attempt < 3; attempt += 1) backgroundFailures.failed(area, new Error("The hub could not answer."));
}

// The exit codes of the reports of 2026-12-23, as Electron gives them.
const ENDED_WITH_SESSION = 1073807364;
const NOT_STARTED_SESSION_ENDS = -1073741205;
const NOT_STARTED = -1073741502;
const ACCESS_VIOLATION = -1073741819;

test("Windows ending the session sends nothing: not the helpers and the window it ends, nor what fails with them", () => {
  later();
  helperGone("Utility", "killed", ENDED_WITH_SESSION);
  for (let restart = 0; restart < 3; restart += 1) {
    helperGone("Utility", "crashed", NOT_STARTED_SESSION_ENDS);
    helperGone("GPU", "crashed", NOT_STARTED_SESSION_ENDS);
  }
  helperGone("GPU", "crashed", NOT_STARTED);
  serverFails("server-ops-send");
  windowGone("killed", ENDED_WITH_SESSION);
  assert.deepEqual(sent, []);
});

test("a helper that could not start as the session ends is a sign by itself", () => {
  later();
  helperGone("GPU", "crashed", NOT_STARTED_SESSION_ENDS);
  assert.deepEqual(sent, []);
});

const databaseFails = () => sdk.captureException(new Error("SQLite operation failed (3221225794)"), {});

test("the app's own processes, ended before any helper, are a sign: a database operation that fails then sends nothing", () => {
  later();
  ownProcessGone(ENDED_WITH_SESSION);
  ownProcessGone(NOT_STARTED >>> 0);
  databaseFails();
  serverFails("server-ops-send");
  doubtPasses();
  assert.deepEqual(sent, []);
});

test("a process that could not start is reported only once no sign of the session's end followed", () => {
  later();
  ownProcessGone(NOT_STARTED >>> 0);
  databaseFails();
  assert.deepEqual(sent, [], "waits");
  ownProcessGone(ENDED_WITH_SESSION);
  doubtPasses();
  assert.deepEqual(sent, [], "the session ended");
  later();
  ownProcessGone(NOT_STARTED >>> 0);
  databaseFails();
  doubtPasses();
  assert.deepEqual(sent, ["SQLite operation failed (3221225794)"], "a broken program");
  databaseFails();
  assert.equal(sent.length, 2, "a later failure does not wait");
});

test("a report that waits goes at once when the app quits by itself, and once only", () => {
  later();
  ownProcessGone(NOT_STARTED >>> 0);
  databaseFails();
  app.emit("before-quit");
  assert.equal(sent.length, 1);
  doubtPasses();
  assert.equal(sent.length, 1);
});

test("a real crash is reported, a program that could not start included", () => {
  later();
  helperGone("GPU", "crashed", ACCESS_VIOLATION);
  helperGone("Utility", "crashed", NOT_STARTED);
  windowGone("crashed", ACCESS_VIOLATION);
  serverFails("server-ops-prepare");
  doubtPasses();
  assert.deepEqual(sent, [
    "'GPU' process exited with 'crashed'",
    "'Utility' process exited with 'crashed'",
    "'renderer' process exited with 'crashed'",
    "The hub could not answer."
  ]);
});

test("after a shutdown the person cancelled, crashes and a fault that goes on are reported again", () => {
  later();
  const window = new EventEmitter();
  app.emit("browser-window-created", {}, window);
  window.emit("query-session-end");
  helperGone("GPU", "crashed", ACCESS_VIOLATION);
  serverFails("server-feed");
  assert.deepEqual(sent, [], "while Windows asks");
  now += WINDOWS_SESSION_END_HOLD_MS;
  helperGone("GPU", "crashed", ACCESS_VIOLATION);
  serverFails("server-feed");
  assert.deepEqual(sent, ["'GPU' process exited with 'crashed'", "The hub could not answer."]);
});
