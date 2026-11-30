import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { scrubCrashReportEvent, type CrashReportEvent } from "./crashReportPrivacy";
import {
  isWindowScreenName,
  parseWindowStateReport,
  rendererGoneReason,
  sanitizeWindowCrashContext,
  windowScreenName
} from "./windowCrashDetails";

test("only screen names the app makes are kept; free text never passes as a screen", () => {
  assert.equal(windowScreenName("chat", ["terminal", "file"]), "chat+terminal+file");
  assert.ok(isWindowScreenName("chat+terminal+file"));
  assert.ok(isWindowScreenName("settings/aws"));
  assert.ok(isWindowScreenName("new-chat"));
  assert.equal(isWindowScreenName("Promotion plan for AccordAgents"), false);
  assert.equal(isWindowScreenName("settings/my secret section"), false);
  assert.equal(isWindowScreenName("chat+notes"), false);
  assert.equal(isWindowScreenName("chat+terminal+terminal"), false);
  assert.equal(isWindowScreenName(42), false);
});

test("a window's report keeps a known screen and sizes, nothing else", () => {
  assert.deepEqual(parseWindowStateReport({ screen: "chat", heapUsedKb: 1024, heapLimitKb: 4_194_304, title: "My chat" }), {
    screen: "chat",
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
    peak_memory_mb: 9e12,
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
    peak_memory_mb: 1_048_576,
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

test("the SDK's report of a window that went away is recognised by its wording", () => {
  assert.equal(rendererGoneReason("'renderer' process exited with 'crashed'"), "crashed");
  assert.equal(rendererGoneReason("'renderer' process exited with 'oom'"), "oom");
  assert.equal(rendererGoneReason("'GPU' process exited with 'crashed'"), undefined);
  assert.equal(rendererGoneReason("TypeError: x is undefined"), undefined);
  assert.equal(rendererGoneReason(undefined), undefined);
  // The wording is the SDK's: if an update changes it, the details stop
  // reaching the report, so this fails first.
  const sdkSource = readFileSync(path.join(require.resolve("@sentry/electron/main"), "../integrations/child-process.js"), "utf8");
  assert.ok(sdkSource.includes("const message = `'${process}' process exited with '${reason}'`;"));
  assert.ok(sdkSource.includes("clientOptions?.getRendererName?.(contents) || 'renderer'"));
});
