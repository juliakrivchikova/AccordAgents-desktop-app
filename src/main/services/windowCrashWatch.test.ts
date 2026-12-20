import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { BrowserWindow, ProcessMetric, WebContents } from "electron";
import { WINDOW_STATE_CHANNEL, WINDOW_STATE_STOP_CHANNEL } from "../../shared/windowCrashDetails";
import { WindowCrashWatch, parseFootprintKb } from "./windowCrashWatch";

interface FakeWindow {
  window: BrowserWindow;
  contents: WebContents;
  emit: (name: string) => void;
  navigate: () => void;
  destroy: () => void;
  setPid: (pid: number) => void;
  sent: string[];
}

function fakeWindow(id: number, pid: number): FakeWindow {
  let currentPid = pid;
  const sent: string[] = [];
  const contents = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    getOSProcessId: () => currentPid,
    send: (channel: string) => { sent.push(channel); }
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
    navigate: () => contents.emit("did-navigate"),
    destroy: () => contents.emit("destroyed"),
    setPid: (next) => { currentPid = next; },
    sent
  };
}

function metric(pid: number, workingSetKb: number, peakKb: number): ProcessMetric {
  return { pid, type: "Tab", memory: { workingSetSize: workingSetKb, peakWorkingSetSize: peakKb } } as ProcessMetric;
}

// Its timer does not keep the test process alive, and the tests take far
// less than one period, so they sample by hand.
function startedWatch(now: () => number, metrics: () => ProcessMetric[]): WindowCrashWatch {
  const watch = new WindowCrashWatch({ now, appMetrics: metrics });
  watch.start();
  return watch;
}

test("a crashed window's details: its memory, heap, exit code, screen and how long it hung", () => {
  // The window reports its footprint; the main process samples its resident
  // memory, also while it hangs.
  let now = 1_000_000;
  let metrics = [metric(41, 3_000_000, 3_100_000)];
  const watch = startedWatch(() => now, () => metrics);
  const fake = fakeWindow(7, 41);
  watch.watch(fake.window);

  watch.report(7, { screen: "chat+terminal", memoryKb: 4_100_000, heapUsedKb: 3_993_600, heapLimitKb: 4_194_304 });
  watch.sample();
  now += 5_000;
  // The window hangs: it stops reporting, the main process keeps sampling.
  metrics = [metric(41, 4_300_000, 4_400_000)];
  now += 15_000;
  fake.emit("unresponsive");
  now += 10_000;

  assert.deepEqual(watch.recordCrash(fake.contents, { exitCode: 5 }), {
    screen: "chat+terminal",
    exit_code: 5,
    memory_mb: 4004,
    resident_mb: 4199,
    peak_resident_mb: 4297,
    js_heap_mb: 3900,
    js_heap_limit_mb: 4096,
    unresponsive_seconds: 10,
    silent_seconds: 30,
    window_visible: true
  });
});

test("after a crash the reloaded window starts afresh, and its own hang is still counted", () => {
  let now = 0;
  let metrics = [metric(10, 2_000_000, 2_000_000)];
  const watch = startedWatch(() => now, () => metrics);
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "settings/machines", heapUsedKb: 900_000, heapLimitKb: 4_194_304 });
  watch.sample();
  fake.emit("unresponsive");
  watch.recordCrash(fake.contents, { exitCode: 5 });

  // Reloaded into a new process that hangs and crashes before it reports.
  fake.setPid(11);
  metrics = [];
  now += 2_000;
  fake.emit("unresponsive");
  now += 7_000;
  assert.deepEqual(watch.recordCrash(fake.contents, { exitCode: 5 }), {
    screen: "unknown",
    exit_code: 5,
    unresponsive_seconds: 7,
    window_visible: true
  });
});

test("a reload that is not a crash forgets the old page's screen and heap", () => {
  const watch = startedWatch(() => 0, () => []);
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "settings/machines", heapUsedKb: 900_000, heapLimitKb: 4_194_304 });
  fake.navigate();
  assert.deepEqual(watch.recordCrash(fake.contents, { exitCode: 5 }), { screen: "unknown", exit_code: 5, window_visible: true });
});

test("a window that answers again is no longer counted as hanging, and bad reports change nothing", () => {
  let now = 0;
  const watch = startedWatch(() => now, () => []);
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "chat" });
  fake.emit("unresponsive");
  now += 3_000;
  fake.emit("responsive");
  watch.report(1, { screen: "Plan for the launch" });
  watch.report(99, { screen: "new-chat" });
  const context = watch.recordCrash(fake.contents, { exitCode: 0 });
  assert.equal(context.screen, "chat");
  assert.equal(context.unresponsive_seconds, undefined);
  assert.equal(context.silent_seconds, 0);
});

test("with reports off nothing is read or kept, and turning them off forgets what was kept", () => {
  let reads = 0;
  const watch = new WindowCrashWatch({ now: () => 0, appMetrics: () => { reads += 1; return [metric(10, 1024, 1024)]; } });
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "chat", heapUsedKb: 2048 });
  fake.emit("unresponsive");
  watch.sample();
  assert.equal(reads, 0);
  assert.deepEqual(watch.recordCrash(fake.contents, { exitCode: 5 }), { screen: "unknown", exit_code: 5, window_visible: true });

  watch.start();
  watch.report(1, { screen: "chat", heapUsedKb: 2048 });
  watch.sample();
  assert.equal(reads, 1);
  // A window that reports while reports are off is told to stop.
  assert.equal(fake.sent.length, 1);
  watch.stop();
  // Turning reports off tells the window to stop sending, and a reloaded
  // page that starts over is told again.
  assert.deepEqual(fake.sent, [WINDOW_STATE_STOP_CHANNEL, WINDOW_STATE_STOP_CHANNEL]);
  watch.report(1, { screen: "chat" });
  assert.equal(fake.sent.length, 3);
  assert.deepEqual(watch.recordCrash(fake.contents, { exitCode: 5 }), { screen: "unknown", exit_code: 5, window_visible: true });
});

test("a crash of a window already torn down is still reported with its exit code", () => {
  const watch = startedWatch(() => 0, () => []);
  const torn = { get id(): number { throw new Error("Object has been destroyed"); } } as unknown as WebContents;
  assert.deepEqual(watch.recordCrash(torn, { exitCode: 11 }), { screen: "unknown", exit_code: 11 });
});

test("the preload uses the channels the main process listens and writes on", async () => {
  const preload = await readFile(path.join(process.cwd(), "src/preload/index.ts"), "utf8");
  assert.ok(preload.includes(`WINDOW_STATE_CHANNEL = "${WINDOW_STATE_CHANNEL}"`));
  assert.ok(preload.includes(`WINDOW_STATE_STOP_CHANNEL = "${WINDOW_STATE_STOP_CHANNEL}"`));
});

test("a closed window is forgotten; a crashed window the app does not watch still gives its exit code", () => {
  const watch = startedWatch(() => 0, () => []);
  const fake = fakeWindow(1, 10);
  watch.watch(fake.window);
  watch.report(1, { screen: "chat" });
  fake.destroy();
  watch.report(1, { screen: "chat" });
  assert.deepEqual(watch.recordCrash(fake.contents, { exitCode: 11 }), { screen: "unknown", exit_code: 11 });
});

test("while a window hangs its full memory is read, and the most it took goes with the crash", async () => {
  let now = 0;
  const readings = [700_000, 760_000, 740_000];
  const asked: number[] = [];
  const watch = new WindowCrashWatch({
    now: () => now,
    appMetrics: () => [],
    footprintKb: async (pid) => { asked.push(pid); return readings.shift(); },
    hungMemorySampleMs: 10
  });
  watch.start();
  const fake = fakeWindow(1, 42);
  watch.watch(fake.window);
  // Nothing is read while the window answers.
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked.length, 0);

  fake.emit("unresponsive");
  await new Promise((r) => setTimeout(r, 45));
  now += 12_000;
  const context = watch.recordCrash(fake.contents, { exitCode: 5 });
  assert.equal(context.hung_memory_mb, Math.round(760_000 / 1024));
  assert.equal(context.unresponsive_seconds, 12);
  assert.ok(asked.every((pid) => pid === 42));
  // The crash ends the readings.
  const asksAtCrash = asked.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked.length, asksAtCrash);
  watch.stop();
});

test("a window that answers again stops the readings, and a late reading never lands on a new page", async () => {
  let release: ((kb: number) => void) | undefined;
  let asks = 0;
  const watch = new WindowCrashWatch({
    now: () => 0,
    appMetrics: () => [],
    footprintKb: () => { asks += 1; return new Promise<number>((resolve) => { release = resolve; }); },
    hungMemorySampleMs: 10
  });
  watch.start();
  const fake = fakeWindow(1, 42);
  watch.watch(fake.window);
  fake.emit("unresponsive");
  // One reading at a time.
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(asks, 1);
  fake.navigate();
  release?.(900_000);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(watch.recordCrash(fake.contents, { exitCode: 5 }).hung_memory_mb, undefined);

  fake.emit("unresponsive");
  fake.emit("responsive");
  const asksAfterAnswer = asks;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asks, asksAfterAnswer);
  watch.stop();
});

test("macOS's footprint tool's total is read in kilobytes", () => {
  const output = [
    "======================================================================",
    "Electron Helper (Renderer) [60955]: 64-bit    Footprint: 37110744 B (16384 bytes per page)",
    "======================================================================",
    "",
    "Auxiliary data:",
    "    phys_footprint: 37143512 B",
    "    phys_footprint_peak: 167379928 B"
  ].join("\n");
  assert.equal(parseFootprintKb(output), 36273);
  assert.equal(parseFootprintKb("footprint: Must specify at least one process"), undefined);
});
