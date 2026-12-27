import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "./args";

// The one-time move's root step (2.9): the installer passes exactly what the
// machine's own files are, and on an instance this app made, that the
// instance takes another computer's environment from its tags (2.2).
const MOVE = ["--take-watchdog", "--user", "ubuntu", "--service", "accordagents-machine", "--install-root", "/home/ubuntu/accordagents-machine",
  "--user-data", "/home/ubuntu/.accordagents/machine"];

test("the move's root step reads its machine's files, and the tags timer only when asked for it", () => {
  assert.deepEqual(parseArgs(MOVE).takeWatchdog, { user: "ubuntu", serviceName: "accordagents-machine",
    installRoot: "/home/ubuntu/accordagents-machine", userDataDir: "/home/ubuntu/.accordagents/machine" });
  assert.equal(parseArgs([...MOVE, "--aws-environments"]).takeWatchdog?.awsEnvironments, true);
  assert.throws(() => parseArgs(["--take-watchdog", "--user", "ubuntu", "--service", "--aws-environments"]), /needs --service/,
    "the flag is never taken for a value");
  assert.throws(() => parseArgs(MOVE.map((arg) => arg === "/home/ubuntu/accordagents-machine" ? "relative/dir" : arg)), /needs --install-root/);
});
