import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ParticipantConfig } from "../../shared/types";
import { GEMINI_API_KEY_SETTINGS } from "../../shared/cliProviderHosts";
import { CliAgentRunner } from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";

// A stand-in for agy: reads its prompt as agy 1.5.25 does in print mode
// (the --print value, else stdin) and says how it came, without a model.
const FAKE_AGY = String.raw`
const fs = require("node:fs");
const [record, ...args] = process.argv.slice(2);
const flag = args.indexOf("--print");
const prompt = flag >= 0 ? args[flag + 1] : fs.readFileSync(0, "utf8");
fs.writeFileSync(record, JSON.stringify({ args, via: flag >= 0 ? "argv" : "stdin", bytes: Buffer.byteLength(prompt), tail: prompt.slice(-9) }));
process.stdout.write(JSON.stringify({ conversation_id: "11111111-2222-4333-8444-555555555555", status: "SUCCESS", response: "ok" }) + "\n");
`;

// Linux takes one argument of 128 KB at most (MAX_ARG_STRLEN) and macOS about
// 1 MB of arguments and environment together: 2 MB fails on both through argv.
const LONG_PROMPT_BYTES = 2 * 1024 * 1024;

test("a member on a Gemini API key gives agy a prompt of any length on stdin, never in argv, new or resumed", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-print-prompt-test-"));
  try {
    const script = path.join(dir, "agy.js");
    const record = path.join(dir, "record.json");
    await writeFile(script, FAKE_AGY, "utf8");
    const agy = path.join(dir, "agy");
    await writeFile(agy, `#!/bin/sh\nexec "${process.execPath}" "${script}" "${record}" "$@"\n`, { mode: 0o755 });
    const member = {
      id: "participant-gemini-key",
      label: "Gera",
      kind: "gemini-cli",
      model: "Gemini 3.5 Flash (Medium)",
      geminiSettings: { ...GEMINI_API_KEY_SETTINGS }
    } as unknown as ParticipantConfig;
    const prompt = `${"x".repeat(LONG_PROMPT_BYTES - 9)}END-MARK.`;

    for (const sessionId of [undefined, "11111111-2222-4333-8444-555555555555"]) {
      const runner = new CliAgentRunner();
      cliParts(runner).cliRuns.providerExecutableForRun = async () => agy;
      const result = await runner.run(member, prompt, undefined, undefined, "chat", undefined, { sessionId, timeoutMs: 20_000 });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.content, "ok");
      const seen = JSON.parse(await readFile(record, "utf8")) as { args: string[]; via: string; bytes: number; tail: string };
      assert.equal(seen.via, "stdin");
      assert.equal(seen.bytes, LONG_PROMPT_BYTES, "the whole prompt, not cut");
      assert.equal(seen.tail, "END-MARK.");
      assert.ok(seen.args.every((arg) => arg.length < 4096), "no prompt in argv");
      assert.equal(seen.args.includes("--conversation"), Boolean(sessionId));
      assert.equal(seen.args[seen.args.indexOf("--output-format") + 1], "json");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
