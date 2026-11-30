import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { BrowserWindow, ProcessMetric, WebContents } from "electron";
import { WindowCrashWatch, type WindowCrashEvent } from "./windowCrashWatch";

interface FakeWindow {
  window: BrowserWindow;
  contents: WebContents;
  emit: (name: string) => void;
  setPid: (pid: number) => void;
}

function fakeWindow(id: number, pid: number): FakeWindow {
  let currentPid = pid;
  const contents = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    getOSProcessId: () => currentPid
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false
  });
  return {
    window: window as unknown as BrowserWindow,
    contents: contents as unknown as WebContents,
    emit: (name) => window.emit(name),
    setPid: (next) => { currentPid = next; }
  };
}

function metric(pid: number, workingSetKb: number, peakKb: number): ProcessMetric {
  return { pid, type: "Tab", memory: { workingSetSize: workingSetKb, peakWorkingSetSize: peakKb } } as ProcessMetric;
}

const rendererGone = (reason: string): WindowCrashEvent => ({ message: `'renderer' process exited with '${reason}'` });
const event = (value: WindowCrashEvent): WindowCrashEvent => value;

test("a window's crash report carries its memory, heap, exit code, screen and how long it hung", () => {
  let now = 1_000_000;
  let metrics = [metric(41, 3_000_000, 3_100_000)];
  const watch = new WindowCrashWatch({ now: () => now, appMetrics: () => metrics });
  const fake = fakeWindow(7, 41);
  watch.watch(fake.window);

  watch.report(7, { screen: "chat+terminal", heapUsedKb: 3_993_600, heapLimitKb: 4_194_304 });
  watch.sample();
  now += 5_000;
  // The window hangs: it stops reporting, the main process keeps sampling.
  metrics = [metric(41, 4_300_000, 4_400_000)];
  now += 15_000;
  fake.emit("unresponsive");
  now += 10_000;
  watch.recordCrash(fake.contents, { reason: "crashed", exitCode: 5 });

  const sent = watch.withWindowCrashDetails(rendererGone("crashed"));
  assert.deepEqual(sent.contexts?.window_crash, {
    screen: "chat+terminal",
    exit_code: 5,
    memory_mb: 4199,
    peak_memory_mb: 4297,
    js_heap_mb: 3900,
    js_heap_limit_mb: 4096,
    unresponsive_seconds: 10,
    silent_seconds: 30,
    window_visible: true
  });
  assert.equal(sent.tags?.window_screen, "chat+terminal");
  // One report per crash: a second event of the same kind gets nothing.
  assert.equal(watch.withWindowCrashDetails(rendererGone("crashed")).contexts, undefined);
});

test("other reports never take a window's crash details", () => {
  const watch = new WindowCrashWatch({ now: () => 0, appMetrics: () => [] });
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.recordCrash(fake.contents, { reason: "crashed", exitCode: 11 });

  assert.equal(watch.withWindowCrashDetails(event({ message: "'GPU' process exited with 'crashed'" })).contexts, undefined);
  assert.equal(watch.withWindowCrashDetails(event({ message: "'renderer' process exited with 'oom'" })).contexts, undefined);
  assert.equal(watch.withWindowCrashDetails(event({ message: "'renderer' process exited with 'crashed'", exception: { values: [] } })).contexts, undefined);
  assert.equal(watch.withWindowCrashDetails(rendererGone("crashed")).contexts?.window_crash?.exit_code, 11);
});

test("a crash the SDK never reports is dropped after a minute", () => {
  let now = 0;
  const watch = new WindowCrashWatch({ now: () => now, appMetrics: () => [] });
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.recordCrash(fake.contents, { reason: "crashed", exitCode: 5 });
  now += 61_000;
  assert.equal(watch.withWindowCrashDetails(rendererGone("crashed")).contexts, undefined);
});

test("after a crash, the reloaded window starts afresh: nothing of the dead page goes with its next crash", () => {
  let now = 0;
  let metrics = [metric(10, 2_000_000, 2_000_000)];
  const watch = new WindowCrashWatch({ now: () => now, appMetrics: () => metrics });
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "settings/aws", heapUsedKb: 900_000, heapLimitKb: 4_194_304 });
  watch.sample();
  fake.emit("unresponsive");
  watch.recordCrash(fake.contents, { reason: "crashed", exitCode: 5 });
  watch.withWindowCrashDetails(rendererGone("crashed"));

  // Reloaded into a new process that crashes before it reports.
  fake.setPid(11);
  metrics = [];
  now += 2_000;
  watch.sample();
  watch.recordCrash(fake.contents, { reason: "crashed", exitCode: 5 });
  assert.deepEqual(watch.withWindowCrashDetails(rendererGone("crashed")).contexts?.window_crash, {
    screen: "unknown",
    exit_code: 5,
    window_visible: true
  });
});

test("a window that answers again is no longer counted as hanging, and bad reports change nothing", () => {
  let now = 0;
  const watch = new WindowCrashWatch({ now: () => now, appMetrics: () => [] });
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "chat" });
  fake.emit("unresponsive");
  now += 3_000;
  fake.emit("responsive");
  watch.report(1, { screen: "Plan for the launch" });
  watch.report(99, { screen: "new-chat" });
  watch.recordCrash(fake.contents, { reason: "oom", exitCode: 0 });
  const context = watch.withWindowCrashDetails(rendererGone("oom")).contexts?.window_crash;
  assert.equal(context?.screen, "chat");
  assert.equal(context?.unresponsive_seconds, undefined);
  assert.equal(context?.silent_seconds, 0);
});

test("a crashed window the app does not watch is still reported with its exit code", () => {
  const watch = new WindowCrashWatch({ now: () => 0, appMetrics: () => [] });
  const loader = fakeWindow(5, 50);
  watch.recordCrash(loader.contents, { reason: "crashed", exitCode: 11 });
  assert.deepEqual(watch.withWindowCrashDetails(rendererGone("crashed")).contexts?.window_crash, { screen: "unknown", exit_code: 11 });
});
