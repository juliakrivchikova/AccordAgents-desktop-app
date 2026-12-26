import type { CloudCliKind, CloudRunWorkerCheck } from "../../../shared/types";

type Fix = "sign-in" | "install" | "fix";
export interface SetupItem { key: string; label: string; ok: boolean; required: boolean; detail: string; fix?: Fix; provider?: CloudCliKind }

const TOOLS: Record<string, { label: string; missing: string }> = {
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
 *  matters to the User; a provider's install and sign-in are one row. */
export function setupItems(checks: CloudRunWorkerCheck[]): SetupItem[] {
  const byId = new Map(checks.map((check) => [check.id as string, check]));
  const items: SetupItem[] = [];
  const add = (item: SetupItem): void => { items.push(item); };
  const connect = byId.get("connect");
  if (connect) add({ key: "connect", label: "Connection to the instance", ok: connect.status === "pass", required: connect.status === "fail", detail: connect.status === "pass" ? "Reached from this computer." : connect.detail ?? "Not reachable." });
  for (const [cli, auth, label, provider] of [["claude", "claude-auth", "Claude Code", "claude-code"], ["codex", "codex-auth", "Codex", "codex-cli"], ["grok", "grok-auth", "Grok", "grok-cli"]] as const) {
    const installed = byId.get(cli);
    const signedIn = byId.get(auth);
    if (!installed && !signedIn) continue;
    if (installed && installed.status !== "pass") {
      add({ key: cli, label, ok: false, required: installed.status === "fail", detail: `Not installed: ${label} members cannot run on the instance.`, fix: installed.fixable ? "install" : undefined });
    } else if (signedIn && signedIn.status !== "pass") {
      add({ key: auth, label, ok: false, required: signedIn.status === "fail", detail: `Not signed in: ${label} members cannot run on the instance.`, fix: "sign-in", provider });
    } else {
      add({ key: auth, label, ok: true, required: false, detail: "Installed and signed in." });
    }
  }
  for (const check of checks) {
    if (["connect", "claude", "claude-auth", "codex", "codex-auth", "grok", "grok-auth"].includes(check.id)) continue;
    const ok = check.status === "pass";
    const tool = TOOLS[check.id];
    if (tool) { add({ key: check.id, label: tool.label, ok, required: check.status === "fail", detail: ok ? "Installed." : tool.missing, fix: !ok && check.fixable ? "install" : undefined }); continue; }
    if (check.id === "git-identity") { add({ key: check.id, label: "Git identity", ok, required: check.status === "fail", detail: ok ? check.detail ? `Commits as ${check.detail}.` : "Set." : "Commits need a name and email.", fix: !ok && check.fixable ? "fix" : undefined }); continue; }
    if (check.id === "sudo") { add({ key: check.id, label: "Administrator rights", ok, required: check.status === "fail", detail: ok ? "The app can install what is missing." : "Without passwordless sudo the app cannot install what is missing." }); continue; }
    if (check.id === "userns") { add({ key: check.id, label: "Codex sandbox", ok, required: check.status === "fail", detail: ok ? "Allowed by the system." : "The system does not allow it: Codex cannot sandbox its commands.", fix: !ok && check.fixable ? "fix" : undefined }); continue; }
    if (check.id === "persistent-storage") { add({ key: check.id, label: "Session storage", ok, required: check.status === "fail", detail: ok ? "Kept on the disk; survives a restart." : "Sessions are on storage that does not survive a restart." }); continue; }
    add({ key: check.id, label: check.label, ok, required: check.status === "fail", detail: check.detail ?? (ok ? "Ready." : "Needs attention."), fix: !ok && check.fixable ? "fix" : undefined });
  }
  return items;
}
