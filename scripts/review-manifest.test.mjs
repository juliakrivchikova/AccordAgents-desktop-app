import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkStatusReceipt, defaultStatusPath, findInvalidUiTokensInDiff, findRiskyCssDeletionsInDiff, generateReviewManifest, parseUiThemeTokens, writeStatusReceipt } from "./review-manifest.mjs";

const REAL_THEME = fs.readFileSync(path.resolve("src/renderer/styles/app-theme.css"), "utf8");

test("ui-* token and risky CSS deletion detectors validate against real app-theme.css and ignore selector edits", () => {
  const tokens = parseUiThemeTokens(REAL_THEME);
  const diff = "@@ -1,3 +1,6 @@\n const ok = 'bg-ui-subtle/80 text-ui-text-2 text-ui-13 text-ui-bg rounded-ui-6 shadow-ui-md ease-ui-out';\n+const good = 'bg-ui-muted text-ui-bg text-ui-text rounded-t-ui-6';\n+const missing = 'text-ui-fg bg-ui-ghost rounded-ui-99';\n+const misused = 'text-ui-muted text-ui-select text-ui-overlay';";
  assert.deepEqual(
    findInvalidUiTokensInDiff("src/renderer/components/chat/example.tsx", diff, tokens).map((i) => [i.token, i.line]),
    [["text-ui-fg", 3], ["bg-ui-ghost", 3], ["rounded-ui-99", 3], ["text-ui-muted", 4], ["text-ui-select", 4], ["text-ui-overlay", 4]]
  );
  assert.deepEqual(findInvalidUiTokensInDiff("src/main/services/foo.ts", diff, tokens), []);
  const cssDiff = "@@ -10,4 +10,2 @@\n-.xterm-viewport { overflow: hidden; }\n-.chat-row.is-active .cm-editor { color: red; }\n+.chat-row.is-active { color: blue; }\n-.normal-class { padding: 4px; }";
  assert.deepEqual(findRiskyCssDeletionsInDiff("src/renderer/styles/app.css", cssDiff).map((h) => h.classes), [[".xterm-viewport"], [".cm-editor"]]);
});

test("review-manifest splits large files <= limit, handles symlinks/binaries, caps docs per file, and invalidates SHA receipts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-manifest-test-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (rel, content) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), content); };
  try {
    git("init", "-b", "beta"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
    write("src/renderer/styles/app-theme.css", REAL_THEME);
    write("scripts/line-ratchets.json", JSON.stringify({ subsystems: { "src/main/services/cliAgents": 1000, "src/renderer/components/chat": 1000 } }));
    write("docs/parity-requirements.md", "Standing decision (2026-12-01): compacting a session preserves its id.\n");
    write("docs/main-session.md", "Decided (2026-12-02): compacting shows its line in sessions.\n");
    write("src/main/services/cliAgents/compacting.ts", "export const a = 1;\n");
    write("src/main/services/cliAgents.compacting.test.ts", "test('guard case', () => {\n  assert.equal(1, 1);\n});\n");
    write("src/renderer/components/chat/card.tsx", "export const Card = () => <div className=\"text-ui-text\" />;\n");
    git("add", "."); git("commit", "-m", "chore: base");

    git("checkout", "-b", "feature-branch");
    write("src/main/services/cliAgents/compacting.ts", `${Array.from({ length: 130 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`);
    write("src/main/services/cliAgents.compacting.test.ts", "test('guard case', () => {\n  assert.equal(2, 2);\n});\n");
    write("src/renderer/components/chat/card.tsx", "export const Card = () => <div className=\"text-ui-fg\" />;\n");
    write("src/renderer/components/chat/untracked.bin", Buffer.from([0, 1, 2, 3]));
    fs.symlinkSync("docs", path.join(dir, "docs-link"));
    git("add", "src/main/services/cliAgents/compacting.ts", "src/main/services/cliAgents.compacting.test.ts", "src/renderer/components/chat/card.tsx");
    git("commit", "-m", "feat: sample change");

    const statusFile = defaultStatusPath(dir);
    const manifest = generateReviewManifest(dir, { base: "beta", maxChunkLines: 60, statusPath: statusFile });
    assert.deepEqual([manifest.summary.totalFiles, manifest.summary.testFiles], [5, 1]);
    assert.ok(manifest.chunks.every((c) => c.lineCount <= 60), "every chunk obeys maxChunkLines");
    assert.equal(manifest.modifiedPreExistingTests[0].removedAssertionLines[0].test, "guard case");
    assert.deepEqual(manifest.docDecisions.map((d) => d.file).sort(), ["docs/main-session.md", "docs/parity-requirements.md"]);

    writeStatusReceipt(statusFile, manifest);
    // Regenerate manifest from disk after writing receipt (verifies no self-invalidation).
    const fresh = generateReviewManifest(dir, { base: "beta", maxChunkLines: 60, statusPath: statusFile });
    assert.equal(checkStatusReceipt(statusFile, fresh, false).ok, true);
    assert.equal(checkStatusReceipt(statusFile, fresh, true).ok, false);

    // Mutating an untracked binary must invalidate the receipt.
    write("src/renderer/components/chat/untracked.bin", Buffer.from([0, 9, 9, 9]));
    assert.equal(checkStatusReceipt(statusFile, generateReviewManifest(dir, { base: "beta", maxChunkLines: 60, statusPath: statusFile }), false).ok, false);

    write("src/renderer/components/chat/card.tsx", "export const Card = () => <div className=\"text-ui-text-2\" />;\n");
    git("add", "src/renderer/components/chat/card.tsx"); git("commit", "-m", "fix: valid token");
    const checkAfter = checkStatusReceipt(statusFile, generateReviewManifest(dir, { base: "beta", maxChunkLines: 60, statusPath: statusFile }), true);
    assert.equal(checkAfter.ok, false);
    assert.ok(checkAfter.errors.some((m) => m.includes("HEAD changed since review")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
