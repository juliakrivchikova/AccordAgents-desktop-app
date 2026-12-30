import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { tinyAsrModel, tinyAsrPacksFor } from "./models";
import { TinyAsrEngine } from "./tinyAsrEngine";
import { TINYASR_PACKS } from "./tinyAsrPacks";

const chosen = (...languages: string[]): Record<string, string[]> =>
  Object.fromEntries(tinyAsrPacksFor(languages).map(({ pack, languages: codes }) => [pack.name, codes]));

test("the Mac's languages pick the fewest recognizers, each for its own languages", () => {
  assert.deepEqual(chosen("en-CY", "ru-CY"), { "en-ru-uk": ["en", "ru"] });
  assert.deepEqual(chosen("en-US"), { "en-ru-uk": ["en"] });
  assert.deepEqual(chosen("pt-BR", "en-US", "de-DE"), { "en-es-it-pt": ["pt", "en"], "fr-de": ["de"] });
  assert.deepEqual(chosen("zh-Hant-TW"), { zh: ["zh-Hant"] });
  assert.deepEqual(chosen("zh-TW", "zh-CN"), { zh: ["zh-Hant", "zh-Hans"] });
  assert.deepEqual(chosen("nb-NO", "sr-Latn-RS"), { "nl-sv-no-da-is-af": ["no-Bokmål"], "bg-sr-hr-bs-sl-mk": ["sr_latn"] });
  assert.deepEqual(chosen("ca-ES", "en-GB"), { "en-ru-uk": ["en"] }, "a language it does not know is left out");
});

test("every recognizer language is reached from a language macOS can be set to", () => {
  const special: Record<string, string> = { sr_latn: "sr-Latn", "no-Bokmål": "nb", "no-Nynorsk": "nn", "ku-Kurmanji": "ku", "ku-Sorani": "ckb" };
  for (const code of new Set(TINYASR_PACKS.flatMap((pack) => pack.languages))) {
    assert.deepEqual(tinyAsrPacksFor([special[code] ?? code]).flatMap(({ languages }) => languages), [code]);
  }
});

test("a Mac set only to languages it does not know cannot pick it", () => {
  const model = tinyAsrModel(() => ({ path: "/engine" }), ["ca-ES"]);
  assert.ok("unavailable" in model.program());
  assert.deepEqual(tinyAsrModel(() => ({ path: "/engine" }), ["en-CY", "ru-CY", "ca-ES"]).languages, ["English", "Russian"]);
});

/** A stand-in program: a shell script given the engine's own arguments. */
async function withProgram(script: string, run: (engine: TinyAsrEngine) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "tinyasr-test-"));
  try {
    const programPath = path.join(dir, "engine");
    await writeFile(programPath, `#!/bin/sh\n${script}\n`);
    await chmod(programPath, 0o755);
    await run(new TinyAsrEngine({ programPath, vadPath: "/vad", lidPath: "/lid", packs: () => [{ path: "/pack one", languages: ["en", "ru"] }] }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the program gets the models, the known language and the recording, and its text comes back", async () => {
  await withProgram('size=$(wc -c | tr -d " "); printf \'{"text":"%s|%s","language":"ru"}\' "$*" "$size"', async (engine) => {
    assert.deepEqual(await engine.transcribe(new Uint8Array(70_000), 5_000, { language: "ru", prompt: "before" }), {
      text: "--vad /vad --lid /lid --pack /pack one en,ru --language ru|70000",
      language: "ru"
    });
  });
});

test("a program that fails, hangs or is stopped ends the recognition with a reason", async () => {
  await withProgram("echo broken model >&2; exit 1", (engine) =>
    assert.rejects(engine.transcribe(new Uint8Array(500_000), 5_000), /broken model/));
  await withProgram("exec sleep 30", (engine) =>
    assert.rejects(engine.transcribe(new Uint8Array(10), 100), /did not answer/));
  await withProgram("exec sleep 30", async (engine) => {
    const heard = assert.rejects(engine.transcribe(new Uint8Array(10), 20_000), /SIGKILL/);
    await engine.stop();
    await heard;
  });
});
