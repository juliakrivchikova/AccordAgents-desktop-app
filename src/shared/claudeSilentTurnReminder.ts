// Claude Code's own reminder to its model that the person has heard nothing
// from it for a while ("say in a few words what you're doing, then
// continue"). In the terminal Claude Code decides when it comes; with
// CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS set it comes after that many
// seconds without a word. Settings → General → "Claude reports progress
// every minute" (the User, 2026-12-01): on by default, as a co-developer asked
// (2026-11-27, he follows a member's work in the chat), the app sets it to 60
// for members on Claude, on this computer and on the machines alike; off, the
// app sets nothing and Claude Code does as in the terminal. A value set in
// Settings → Environment or on the computer always wins.

export const CLAUDE_SILENT_TURN_REMINDER_SECONDS_ENV = "CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS";

/** Every minute unless the User turned it off. */
export function claudeSilentTurnReminderEveryMinute(stored: unknown): boolean {
  return stored !== false;
}

/** What the app sets for a member's Claude Code unless the computer or
 *  Settings → Environment set it: nothing when the switch is off. */
export function claudeSilentTurnReminderDefaults(everyMinute: boolean): Record<string, string> {
  return everyMinute ? { [CLAUDE_SILENT_TURN_REMINDER_SECONDS_ENV]: "60" } : {};
}
