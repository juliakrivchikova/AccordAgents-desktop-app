import { t, type AppText, tMessage, tOwn } from "@/renderer/lib/i18n";
import type { CloudRunWorkerCheck } from "../../../shared/types";

type Fix = "install" | "fix";
export interface SetupItem { key: string; label: string; ok: boolean; required: boolean; detail: string; fix?: Fix }

const TOOLS: Record<string, { label: string; missing: AppText }> = {
  "gh": { label: "GitHub CLI", missing: "Missing: agents cannot open pull requests." },
  "git": { label: "git", missing: "Missing: agents cannot commit." },
  "node": { label: "Node.js", missing: "Missing: the program on the instance needs it." },
  "java": { label: "Java", missing: "Missing: agents cannot build or test Java projects." },
  "build-essential": { label: "Build tools", missing: "Missing: native npm packages cannot be built." },
  "browser": { label: "Browser for QA", missing: "Missing: agents cannot check web pages in a browser." },
  "headless-display": { label: "Screen for Electron QA", missing: "Missing: agents cannot start Electron apps." },
  "sqlite3": { label: "sqlite3", missing: "Missing: apps that need it cannot start." },
  "rsync": { label: "rsync", missing: "Missing: projects cannot be copied to the instance." }
};
/** The doctor's checks, said in product words, one row per thing that
 *  matters to the User. An agent's CLI shows only while it is not installed:
 *  its account, signed in or not, is in Accounts. */
export function setupItems(checks: CloudRunWorkerCheck[]): SetupItem[] {
  const byId = new Map(checks.map((check) => [check.id as string, check]));
  const items: SetupItem[] = [];
  const add = (item: SetupItem): void => { items.push(item); };
  const connect = byId.get("connect");
  if (connect) {
    add({
      key: "connect",
      label: t("Connection to the instance"),
      ok: connect.status === "pass",
      required: connect.status === "fail",
      detail: connect.status === "pass" ? t("Reached from this computer.") : connect.detail ? tMessage(connect.detail) : t("Not reachable.")
    });
  }
  for (const [cli, label] of [["claude", "Claude Code"], ["codex", "Codex"], ["grok", "Grok"]] as const) {
    const installed = byId.get(cli);
    if (!installed || installed.status === "pass") continue;
    add({
      key: cli,
      label,
      ok: false,
      required: installed.status === "fail",
      detail: t("Not installed: {label} members cannot run on the instance.", { label }),
      fix: installed.fixable ? "install" : undefined
    });
  }
  for (const check of checks) {
    if (["connect", "claude", "claude-auth", "codex", "codex-auth", "grok", "grok-auth"].includes(check.id)) continue;
    const ok = check.status === "pass";
    const tool = TOOLS[check.id];
    if (tool) {
      add({ key: check.id, label: tOwn(tool.label, "Build tools", "Browser for QA", "Screen for Electron QA"), ok, required: check.status === "fail", detail: ok ? t("Installed.") : t(tool.missing), fix: !ok && check.fixable ? "install" : undefined });
      continue;
    }
    if (check.id === "git-identity") {
      add({
        key: check.id,
        label: t("Git identity"),
        ok,
        required: check.status === "fail",
        detail: ok ? check.detail ? t("Commits as {identity}.", { identity: check.detail }) : t("Set.") : t("Commits need a name and email."),
        fix: !ok && check.fixable ? "fix" : undefined
      });
      continue;
    }
    if (check.id === "sudo") {
      add({
        key: check.id,
        label: t("Administrator rights"),
        ok,
        required: check.status === "fail",
        detail: ok ? t("The app can install what is missing.") : t("Without passwordless sudo the app cannot install what is missing.")
      });
      continue;
    }
    if (check.id === "userns") {
      add({
        key: check.id,
        label: t("Codex sandbox"),
        ok,
        required: check.status === "fail",
        detail: ok ? t("Allowed by the system.") : t("The system does not allow it: Codex cannot sandbox its commands."),
        fix: !ok && check.fixable ? "fix" : undefined
      });
      continue;
    }
    if (check.id === "persistent-storage") {
      add({
        key: check.id,
        label: t("Session storage"),
        ok,
        required: check.status === "fail",
        detail: ok ? t("Kept on the disk; survives a restart.") : t("Sessions are on storage that does not survive a restart.")
      });
      continue;
    }
    add({
      key: check.id,
      label: tMessage(check.label),
      ok,
      required: check.status === "fail",
      detail: check.detail ? tMessage(check.detail) : (ok ? t("Ready.") : t("Needs attention.")),
      fix: !ok && check.fixable ? "fix" : undefined
    });
  }
  return items;
}
