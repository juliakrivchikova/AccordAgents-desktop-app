import { systemPreferences } from "electron";
import { t } from "../../shared/i18n";
import { runCommand, windowsPowerShellPath } from "../services/command";
import { WINDOWS_CONFIRM_USER } from "./userPresenceWindows";

/** Sooner than this nobody answered: the system could not ask. */
const TOO_SOON_MS = 500;

/** `refused`: why the system could not ask; none when the User said no. */
export type UserPresence = { confirmed: true } | { confirmed: false; refused?: string };

/**
 * Asks the system whether the person at the computer is its User: Touch ID or
 * the password on a Mac, Windows Hello or the password on Windows. `reason`
 * reads after "AccordAgents is trying to", in the User's language.
 */
export async function confirmUserPresence(reason: string): Promise<UserPresence> {
  const asked = Date.now();
  try {
    if (process.platform === "darwin") await systemPreferences.promptTouchID(reason);
    else if (process.platform === "win32") await askWindows(reason);
    else return { confirmed: false, refused: t("This system has no way to confirm that it is you.") };
    return { confirmed: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { confirmed: false, ...(Date.now() - asked < TOO_SOON_MS ? { refused: message } : {}) };
  }
}

/** Before a change of the User's locked text is let through; false when she said no. */
export async function confirmLockedChanges(papers: readonly string[]): Promise<boolean> {
  const presence = await confirmUserPresence(papers.length === 1
    ? t("apply a change of locked text in “{name}”", { name: papers[0]! })
    : t("apply {count} changes of locked text", { count: papers.length }));
  if (!presence.confirmed && presence.refused) throw new Error(presence.refused);
  return presence.confirmed;
}

async function askWindows(reason: string): Promise<void> {
  const result = await runCommand(windowsPowerShellPath(), ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_CONFIRM_USER], {
    env: { ...process.env, ACCORDAGENTS_CONFIRM: t("AccordAgents is trying to {reason}.", { reason }) }, primeLoginShellEnv: false, timeoutMs: 5 * 60_000
  });
  if (result.stdout.trim() !== "confirmed") throw new Error("Not confirmed.");
}
