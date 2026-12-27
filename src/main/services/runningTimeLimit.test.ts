import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { startRunningTimeLimit } from "./runningTimeLimit";

/** Runs a 45 s limit whose slices each end `late(n)` ms late (n from 1);
 *  returns after how many slices it was over, or undefined. */
function slicesUntilExpired(t: TestContext, late: (slice: number) => number, most = 200): number | undefined {
  let clock = 0;
  let over = false;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const now = t.mock.method(performance, "now", () => clock);
  const cancel = startRunningTimeLimit(45_000, () => { over = true; });
  try {
    for (let slice = 1; slice <= most; slice += 1) {
      clock += 1000 + late(slice);
      t.mock.timers.tick(1000);
      if (over) return slice;
    }
    return undefined;
  } finally {
    cancel();
    now.mock.restore();
    t.mock.timers.reset();
  }
}

test("a limit is over after its running time, however long the computer slept", (t) => {
  const night = 8 * 60 * 60 * 1000;
  assert.equal(slicesUntilExpired(t, () => 0), 45);
  assert.equal(slicesUntilExpired(t, (slice) => slice === 3 ? night : 0), 44, "one sleep costs a second");
  assert.equal(slicesUntilExpired(t, (slice) => slice === 45 ? night : 0), 46, "a sleep at its very end leaves time to read the answer");
});

test("an app that is busy all the time still stops a database that hangs", (t) => {
  assert.equal(slicesUntilExpired(t, () => 900), 24, "short delays count in full");
  assert.equal(slicesUntilExpired(t, () => 5000), 24, "long ones count in part");
});
