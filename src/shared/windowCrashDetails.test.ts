import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { scrubCrashReportEvent, type CrashReportEvent } from "./crashReportPrivacy";
import {
  REPORTED_WINDOW_EXITS,
  SDK_REPORTED_PROCESS_EXITS,
  isSdkWindowExitReport,
  isWindowScreenName,
  parseWindowStateReport,
  sanitizeWindowCrashContext,
  windowExitLevel,
  windowExitMessage,
  windowExitReason,
  windowScreenFor,
  windowScreenName
} from "./windowCrashDetails";

test("only screen names the app makes are kept; free text never passes as a screen", () => {
  assert.equal(windowScreenName("chat", ["terminal", "file"]), "chat+terminal+file");
  assert.ok(isWindowScreenName("chat+terminal+file"));
  assert.ok(isWindowScreenName("settings/machines"));
  assert.ok(isWindowScreenName("new-chat"));
  assert.equal(isWindowScreenName("Promotion plan for AccordAgents"), false);
  assert.equal(isWindowScreenName("settings/my secret section"), false);
  assert.equal(isWindowScreenName("chat+notes"), false);
  assert.equal(isWindowScreenName("chat+terminal+terminal"), false);
  assert.equal(isWindowScreenName(42), false);
});

test("a chat's side panel is part of the screen only while that chat is the view", () => {
  assert.equal(windowScreenFor("chat", true, "documents"), "chat+terminal+documents");
  assert.equal(windowScreenFor("chat", false, "thread"), "chat+thread");
  assert.equal(windowScreenFor("settings/machines", false, "documents"), "settings/machines");
  assert.equal(windowScreenFor("new-chat", true, "file"), "new-chat+terminal");
  for (const screen of [windowScreenFor("chat", true, "accord"), windowScreenFor("chat", false, "member")]) {
    assert.ok(isWindowScreenName(screen), screen);
  }
});

test("a window's report keeps a known screen and sizes, nothing else", () => {
  assert.deepEqual(parseWindowStateReport({ screen: "chat", memoryKb: 2048, heapUsedKb: 1024, heapLimitKb: 4_194_304, title: "My chat" }), {
    screen: "chat",
    memoryKb: 2048,
    heapUsedKb: 1024,
    heapLimitKb: 4_194_304
  });
  assert.deepEqual(parseWindowStateReport({ screen: "My chat", heapUsedKb: -1, heapLimitKb: Number.NaN }), {});
  assert.deepEqual(parseWindowStateReport("chat"), {});
});

test("the crash context keeps whole numbers within bounds, a known screen and a flag", () => {
  assert.deepEqual(sanitizeWindowCrashContext({
    screen: "chat+terminal",
    exit_code: 5,
    memory_mb: 4012.6,
    resident_mb: 230,
    peak_resident_mb: 9e12,
    js_heap_mb: 3990,
    js_heap_limit_mb: 4096,
    unresponsive_seconds: 10.4,
    silent_seconds: -3,
    window_visible: true,
    chat_title: "Promotion plan",
    last_message: "secret"
  }), {
    screen: "chat+terminal",
    exit_code: 5,
    memory_mb: 4013,
    resident_mb: 230,
    peak_resident_mb: 1_048_576,
    js_heap_mb: 3990,
    js_heap_limit_mb: 4096,
    unresponsive_seconds: 10,
    silent_seconds: 0,
    window_visible: true
  });
  assert.deepEqual(sanitizeWindowCrashContext({ screen: "whatever", exit_code: "5" }), { screen: "unknown" });
  // A Windows status read as a signed number stays as it is.
  assert.equal(sanitizeWindowCrashContext({ screen: "chat", exit_code: -1073741819 })?.exit_code, -1073741819);
  assert.equal(sanitizeWindowCrashContext(undefined), undefined);
});

test("the scrubber sends the crash context through the same gate", () => {
  const event = scrubCrashReportEvent<CrashReportEvent>({
    message: "'renderer' process exited with 'crashed'",
    contexts: {
      window_crash: { screen: "chat", exit_code: 5, memory_mb: 120, note: "/Users/julia/secret.md" },
      device: { memory_size: 25769803776 }
    }
  }, "/Users/julia");
  assert.deepEqual(event.contexts, { window_crash: { screen: "chat", exit_code: 5, memory_mb: 120 } });
});

test("the app's report of a window's exit replaces the SDK's, worded and leveled the same", () => {
  assert.equal(windowExitMessage("crashed"), "'renderer' process exited with 'crashed'");
  assert.equal(windowExitLevel("crashed"), "fatal");
  assert.equal(windowExitLevel("oom"), "fatal");
  assert.equal(windowExitLevel("abnormal-exit"), "warning");
  assert.equal(windowExitLevel("killed"), "warning");
  assert.equal(windowExitMessage("killed"), "'renderer' process exited with 'killed'");
  assert.equal(windowExitReason("'renderer' process exited with 'oom'"), "oom");
  assert.equal(windowExitReason("'GPU' process exited with 'crashed'"), undefined);

  // The SDK's own report is dropped; the app's (with its context), a helper
  // process's and an error are not.
  assert.equal(isSdkWindowExitReport({ message: "'renderer' process exited with 'crashed'" }), true);
  assert.equal(isSdkWindowExitReport({ message: "'renderer' process exited with 'crashed'", contexts: { window_crash: { screen: "chat" } } }), false);
  assert.equal(isSdkWindowExitReport({ message: "'GPU' process exited with 'crashed'" }), false);
  assert.equal(isSdkWindowExitReport({ message: "'renderer' process exited with 'crashed'", exception: { values: [] } }), false);
  assert.equal(isSdkWindowExitReport({ message: "TypeError: x is undefined" }), false);

  // The wording, levels and list are the SDK's: if an update changes them,
  // the SDK's report would no longer be dropped, or the issue would split.
  const sdkSource = readFileSync(path.join(require.resolve("@sentry/electron/main"), "../integrations/child-process.js"), "utf8");
  assert.ok(sdkSource.includes("const message = `'${process}' process exited with '${reason}'`;"));
  assert.ok(sdkSource.includes("clientOptions?.getRendererName?.(contents) || 'renderer'"));
  assert.match(sdkSource, /case 'abnormal-exit':\s*case 'killed':\s*return \{ message, level: 'warning'/);
  assert.match(sdkSource, /case 'crashed':\s*case 'oom':\s*case 'launch-failed':\s*case 'integrity-failure':\s*return \{ message, level: 'fatal'/);
  assert.deepEqual([...SDK_REPORTED_PROCESS_EXITS].sort(), ["abnormal-exit", "crashed", "integrity-failure", "launch-failed", "oom"]);
  // A window the system ended is the app's own report only: the SDK would
  // report every helper process ended the same way.
  assert.deepEqual([...REPORTED_WINDOW_EXITS].sort(), ["abnormal-exit", "crashed", "integrity-failure", "killed", "launch-failed", "oom"]);
  // With a Dedupe integration the SDK's report, sent right after the app's
  // and worded the same, could drop the app's one; the main process has none.
  const sdkDefaults = readFileSync(path.join(require.resolve("@sentry/electron/main"), "../sdk.js"), "utf8");
  assert.doesNotMatch(sdkDefaults, /dedupe/i);
});
