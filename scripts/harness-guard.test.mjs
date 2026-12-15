import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildHarnessMessage, classifyRepoFiles, evaluatePushGate, inspectTranscript, readHardStops } from "./harness-guard.mjs";
import { defaultStatusPath, generateReviewManifest, writeStatusReceipt } from "./review-manifest.mjs";

test("harness-guard reads AGENTS.md stops, inspects multi-CLI transcripts, gates shared pushes/PRs, and runs configured hooks", () => {
  assert.ok(readHardStops(process.cwd()).length >= 4);
  const cls = classifyRepoFiles(["src/renderer/a.tsx", "src/main/services/chat.ts", "src/main/services/chat.x.test.ts"]);
  assert.deepEqual(cls.buckets, ["tests_modified", "renderer_ui", "parity_runtime"]);
  assert.match(buildHarnessMessage({ compacted: true, loadedSkills: ["implement-change"], changes: { ...cls, root: process.cwd() }, newBuckets: cls.buckets }), /post-compaction re-inject[\s\S]*implement-change[\s\S]*Guard tests/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-harness-guard-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (rel, content) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), content); };
  try {
    write("t.jsonl", [
      JSON.stringify({ type: "CHECKPOINT" }),
      JSON.stringify({ tool_calls: [{ name: "read_file", args: { Path: "/repo/.agents/skills/agy-skill/SKILL.md" } }] }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "implement-change" } }] } }),
      JSON.stringify({ type: "custom_tool_call", name: "exec", input: "cat .agents/skills/renderer-ui-code/SKILL.md" }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "mentioned skills/fake-prose/SKILL.md only" }] } })
    ].join("\n"));
    assert.deepEqual(inspectTranscript(path.join(dir, "t.jsonl")), { checkpoints: 1, loadedSkills: ["agy-skill", "implement-change", "renderer-ui-code"] });
    git("init", "-b", "beta"); git("config", "user.name", "Test"); git("config", "user.email", "t@e.co");
    write("scripts/review-manifest.mjs", "// marker\n"); write("src/renderer/styles/app-theme.css", "@theme inline { --color-ui-text: #111; --color-ui-text-2: #555; }\n");
    write("src/renderer/a.tsx", "export const A = () => <div className=\"text-ui-text\" />;\n"); git("add", "."); git("commit", "-m", "chore: base"); git("update-ref", "refs/remotes/origin/beta", "HEAD");
    assert.equal(evaluatePushGate(dir, "git add -A && git commit -m 'x' && git push origin beta").allowed, false);
    assert.equal(evaluatePushGate(dir, "git commit -F - <<'EOF'\ndon't break\nEOF\ngit push origin beta").allowed, false);
    git("checkout", "-b", "feat-guard"); write("src/renderer/a.tsx", "export const A = () => <div className=\"text-ui-ghost\" />;\n"); git("add", "."); git("commit", "-m", "feat: invalid token");
    for (const [cmd, ok] of [
      ["git push origin feat-guard", true], ["git push -n origin beta", true], ["git push --delete origin old", true], ["git commit -m 'docs; git push origin beta'", true], ["grep -E \"gh pr create|git push\" docs", true], ["cat <<'EOF' > x.md\ngit push --no-verify origin beta\nEOF", true], ["git checkout beta src/a.ts && git commit -m x && git push", true], ["git checkout beta && git checkout - && git push", true],
      ["git push --no-verify origin feat-guard", false], ["echo ok\ngit push origin beta", false], ["# let's push\ngit push origin beta", false], ["HUSKY=0 git push origin HEAD:beta", false], ["git push origin beta :old", false], ["git push --all origin", false], ["git push origin $(git branch --show-current)", false], ["cd \"$REPO\" && git push origin beta", false], ["gh pr create --base beta", false],
      ["git checkout beta && git merge --no-ff feat-guard && git push", false], ["git switch beta\ngit push origin HEAD", false], ["cat <<< foo\ngit push origin beta", false], ["node -e \"console.log(1 << 20)\"\ngit push origin beta", false], ["git commit -m \"docs: explain <<EOF\"\ngit push origin beta", false], ["git push origin beta>/dev/null", false], ["git push origin beta&>/tmp/x.log", false], ["git commit -m \"title\n\nbody\" && cat <<'EOF' > /tmp/x\nit's\nEOF\ngit push origin beta", false], ["cd scripts && ls && cd .. && git push origin beta", false], ["cd scripts && ls && cd .. && gh pr create --base beta", false]
    ]) assert.equal(evaluatePushGate(dir, cmd).allowed, ok, cmd);
    const statusPath = defaultStatusPath(dir); writeStatusReceipt(statusPath, generateReviewManifest(dir, { base: "beta", committedOnly: true, statusPath }));
    assert.equal(evaluatePushGate(dir, "gh pr create --base beta").allowed, false, "strict rejects invalid ui-*");
    write("src/renderer/a.tsx", "export const A = () => <div className=\"text-ui-text-2\" />;\n"); git("add", "."); git("commit", "-m", "fix: valid token");
    assert.equal(evaluatePushGate(dir, "gh pr create --base beta").allowed, false, "stale HEAD");
    writeStatusReceipt(statusPath, generateReviewManifest(dir, { base: "beta", committedOnly: true, statusPath }));
    assert.deepEqual([evaluatePushGate(dir, "gh pr create --base beta --body-file - <<'EOF'\n\"Foo (old)\"\nEOF").allowed, evaluatePushGate(dir, "git push origin HEAD:beta 2>&1 | tail -5").allowed], [true, true]);
    fs.writeFileSync(statusPath, "{bad json"); assert.equal(evaluatePushGate(dir, "git push origin HEAD:beta").allowed, false, "corrupt receipt");
    git("checkout", "beta"); git("merge", "--no-ff", "feat-guard", "-m", "merge");
    assert.deepEqual([evaluatePushGate(dir, "git push origin 2>&1").allowed, evaluatePushGate(dir, "git push origin > /tmp/x.log").allowed, evaluatePushGate(dir, "git checkout package-lock.json && git push").allowed, evaluatePushGate(dir, "git checkout --theirs package-lock.json && git add -A && git commit --no-edit && git push").allowed, evaluatePushGate(dir, "git checkout HEAD package-lock.json && git push origin HEAD").allowed, evaluatePushGate(dir, "git checkout feat-guard && git checkout - && git merge feat-guard && git push").allowed], [false, false, false, false, false, false], "redirect, path checkout, or checkout - on beta cannot bypass");
    const agyCmd = JSON.parse(fs.readFileSync(".agents/hooks.json", "utf8"))["accordagents-harness"].PreToolUse[0].hooks[0].command;
    const claudeCmd = JSON.parse(fs.readFileSync(".claude/settings.json", "utf8")).hooks.PreToolUse[0].hooks[0].command;
    const codexCmd = JSON.parse(fs.readFileSync(".codex/hooks.json", "utf8")).hooks.PreToolUse[0].hooks[0].command;
    assert.equal(JSON.parse(spawnSync(agyCmd, { cwd: path.resolve(".agents"), shell: true, encoding: "utf8", input: JSON.stringify({ cwd: process.cwd(), toolCall: { args: { CommandLine: "git push --no-verify origin beta" } } }) }).stdout).decision, "deny");
    for (const [cmd, extra] of [[claudeCmd, { CLAUDE_PROJECT_DIR: process.cwd() }], [codexCmd, {}]]) {
      assert.equal(JSON.parse(spawnSync(cmd, { cwd: path.resolve("scripts"), shell: true, encoding: "utf8", env: { ...process.env, ...extra }, input: JSON.stringify({ cwd: path.resolve("scripts"), tool_input: { command: "git push --no-verify origin beta" } }) }).stdout).hookSpecificOutput.permissionDecision, "deny");
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
