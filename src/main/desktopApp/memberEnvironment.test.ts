import assert from "node:assert/strict";
import test from "node:test";
import { isEnvironmentSaveResult, type EnvironmentNameState } from "../../shared/environmentSave";
import type { NewChatDefaults } from "../../shared/types";
import type { DesktopApp } from "./desktopApp";
import { saveMemberEnvironment } from "./memberEnvironment";

/** The computer's side of a member's save (a local member's, or a machine
 *  member's through the machine link), with a fake Settings. */
function computer(switchOn: boolean, states: Record<string, EnvironmentNameState> = {}) {
  const saves: Array<{ name: string; replace: boolean }> = [];
  let restarts = 0;
  let defaults: NewChatDefaults = { compactWithoutAsking: true, ...(switchOn ? { saveEnvironmentWithoutAsking: true as const } : {}) };
  const app = {
    settingsService: {
      getPublicSettings: async () => ({ newChatDefaults: defaults }),
      agentEnvironmentNameState: async (name: string) => states[name] ?? "absent",
      saveMemberAgentEnvironmentVariable: async (name: string, _value: string, replace: boolean) => {
        saves.push({ name, replace });
        const now = states[name] ?? "absent";
        if (now !== "absent" && !replace) return now;
        states[name] = "listed";
        return now === "listed" || now === "switched-off" ? "replaced" : "saved";
      }
    },
    cliAgentRunner: {
      environmentChanged: async () => { restarts += 1; },
      invalidateAgentReadiness: () => undefined
    },
    cliMemorySync: { projectsChanged: () => undefined }
  } as unknown as DesktopApp;
  const setSwitch = (on: boolean): void => {
    defaults = { compactWithoutAsking: true, ...(on ? { saveEnvironmentWithoutAsking: true as const } : {}) };
  };
  return { app, saves, restarts: () => restarts, setSwitch };
}

test("the computer saves a new variable without a card only while the User's switch is on here; turned off after a machine read it, nothing is saved and the member's card is asked", async () => {
  const on = computer(true, { LISTED_TOKEN: "listed" });
  assert.equal(await saveMemberEnvironment(on.app, "NEW_TOKEN", "v", false), "saved");
  assert.equal(await saveMemberEnvironment(on.app, "LISTED_TOKEN", "v", false), "listed", "an existing one is never replaced without her card");
  assert.equal(on.restarts(), 1, "members take the new set once");

  // A machine still holds the switch as on: the computer that keeps
  // Settings → Environment has it off now.
  on.setSwitch(false);
  assert.equal(await saveMemberEnvironment(on.app, "LATE_TOKEN", "v", false), "absent", "where it stands, for the card's words");
  assert.equal(await saveMemberEnvironment(on.app, "LISTED_TOKEN", "v", false), "listed");
  assert.deepEqual(on.saves.map((save) => save.name), ["NEW_TOKEN", "LISTED_TOKEN"], "nothing was sent to Settings with the switch off");
  assert.equal(await saveMemberEnvironment(on.app, "LATE_TOKEN", "v", true), "saved", "an approved card saves whatever the switch says");
  assert.equal(on.restarts(), 2);

  // The machine link carries the answer: `absent` is one the machine accepts.
  for (const answer of ["saved", "replaced", "listed", "switched-off", "deleted", "absent"]) assert.equal(isEnvironmentSaveResult(answer), true, answer);
  assert.equal(isEnvironmentSaveResult("something"), false);
});
