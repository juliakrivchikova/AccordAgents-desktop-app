import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { compareSnapshots, snapshotForTarget } from "../../../../shared/sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT, type ChatProviderKind, type SessionExportResult, type SessionSnapshot, type SessionSnapshotItem, type SessionSnapshotPart } from "../../../../shared/types";
import { importDifferences, transcriptAdapterFor } from "./index";

/** The step-0 probes: docs/design/provider-switch/probes, its fixture.json the session every adapter is checked with. */
export const PROBES = path.resolve("docs/design/provider-switch/probes");

export type FixturePart = { type: "text" | "image"; text?: string; mimeType?: string; path?: string; sha256?: string };

export interface FixtureItem {
  type: "message" | "reasoning" | "tool_call" | "tool_result";
  role?: "user" | "assistant";
  parts?: FixturePart[];
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  callId?: string;
  isError?: boolean;
  content?: FixturePart[];
}

export async function fixtureItems(): Promise<FixtureItem[]> {
  return (JSON.parse(await readFile(path.join(PROBES, "fixture.json"), "utf8")) as { items: FixtureItem[] }).items;
}

/** A part of the fixture as the snapshot has it: a picture read from its file, checked against its hash. */
export async function fixturePart(part: FixturePart): Promise<SessionSnapshotPart> {
  if (part.type === "text") return { type: "text", text: part.text ?? "" };
  const data = await readFile(path.join(PROBES, part.path ?? ""));
  assert.equal(createHash("sha256").update(data).digest("hex"), part.sha256);
  return { type: "image", mimeType: part.mimeType ?? "", dataBase64: data.toString("base64") };
}

const words = (text: string): SessionSnapshotPart => ({ type: "text", text });
const shot = (name: string): SessionSnapshotPart => ({ type: "image", mimeType: "image/png", dataBase64: Buffer.from(name).toString("base64") });

/** Pictures before, between and after texts: in a user's message and in a tool's result, one of them only a picture. */
export const PICTURES_BETWEEN_TEXTS: SessionSnapshotItem[] = [
  { type: "message", role: "user", parts: [shot("red"), words("Compare it with"), shot("green"), words("please.")] },
  { type: "tool_call", id: "call_steps", name: "browser", arguments: "{}" },
  { type: "tool_call", id: "call_shot", name: "screenshot", arguments: "{}" },
  { type: "tool_result", callId: "call_steps", content: [words("Step 1"), shot("one"), words("Step 2: no picture"), words("Step 3"), shot("three")] },
  { type: "tool_result", callId: "call_shot", content: [shot("only")] },
  { type: "message", role: "assistant", parts: [words("Done.")] }
];

/** Moves them into a CLI and reads them back: every word and picture is there, a lost or swapped picture is seen, and the next move changes nothing. */
export async function movePictures(kind: ChatProviderKind, place: { cwd: string; env: NodeJS.ProcessEnv }): Promise<SessionSnapshotItem[]> {
  const adapter = transcriptAdapterFor(kind);
  const source: SessionSnapshot = { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "pictures" }, items: PICTURES_BETWEEN_TEXTS };
  const given = snapshotForTarget(source, kind);
  const { sessionId } = await adapter.importSession({ snapshot: given, cwd: place.cwd, env: place.env });
  const read: SessionExportResult = await adapter.exportSession({ sessionId, cwd: place.cwd, env: place.env });
  if (!read.ok) assert.fail(read.block.detail);
  const back = read.snapshot;
  const differs = (items: SessionSnapshotItem[]) => compareSnapshots(given, { ...back, items }, importDifferences(kind))?.what;
  assert.equal(differs(back.items), undefined);
  const withPictures = (change: (pictures: SessionSnapshotPart[]) => SessionSnapshotPart[]) => back.items.map((item) => item.type === "tool_result" && item.callId === "call_steps"
    ? { ...item, content: [...item.content.filter((part) => part.type === "text"), ...change(item.content.filter((part) => part.type === "image"))] } : item);
  assert.equal(differs(withPictures((pictures) => pictures.slice(1))), "tool_result-differs", "a picture is missing");
  assert.equal(differs(withPictures((pictures) => pictures.reverse())), "tool_result-differs", "two pictures are swapped");
  for (const next of ["claude-code", "codex-cli", kind] as const) assert.deepEqual(snapshotForTarget(back, next).items, back.items, "no second pointer on the way on or back");
  return back.items;
}
