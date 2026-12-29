import assert from "node:assert/strict";
import test from "node:test";
import { memberProviderAt, movedTokensText, providerSwitchReasonText, providerSwitchTokenEstimate, providerSwitchVerdict, insertsApproximateText, insertsPartsLine } from "./providerSwitch";
import type { ChatProviderKind, ProviderSwitchUnavailableReason, SessionSnapshotMeasure, SessionTransferBlockCode } from "./types";

function measure(patch: Partial<SessionSnapshotMeasure> = {}): SessionSnapshotMeasure {
  return { textBytes: 100_000, items: 200, images: 0, imageBytes: 0, imageSizes: [], imageTypes: [], longestToolResultBytes: 1_000, reasoningBytes: 0, ...patch };
}

test("a session's size is the target's own part, its rate for the text and own reasoning, the framing and the pictures", () => {
  assert.equal(providerSwitchTokenEstimate(measure({ reasoningBytes: 5_000 }), "codex-cli"), 60_000 + 105_000 * 0.35 + 200 * 100);
  assert.equal(providerSwitchTokenEstimate(measure(), "grok-cli"), 60_000 + 50_000 + 20_000);
});

test("a picture counts by its size where the target does, and as the most it takes when the size is not known", () => {
  const pictures = (kind: ChatProviderKind, ...imageSizes: SessionSnapshotMeasure["imageSizes"]) =>
    providerSwitchTokenEstimate(measure({ images: imageSizes.length, imageSizes }), kind) - providerSwitchTokenEstimate(measure(), kind);
  const screenshot = { width: 1280, height: 800 };
  assert.deepEqual([pictures("claude-code", screenshot), pictures("codex-cli", screenshot)], [46 * 29, 1_200]);
  const huge = { width: 8_000, height: 8_000 };
  for (const [kind, most] of [["claude-code", 4_784], ["codex-cli", 12_000], ["gemini-cli", 4_500], ["grok-cli", 12_000]] as const) {
    assert.deepEqual([pictures(kind, undefined), pictures(kind, huge, undefined)], [most, 2 * most], kind);
  }
});

test("a model is offered only when the session fits whole below the point its CLI compacts", () => {
  const needed = providerSwitchTokenEstimate(measure(), "claude-code");
  assert.deepEqual(providerSwitchVerdict(measure(), "claude-code", { autoCompactTokens: needed + 1, acceptsImages: true }),
    { available: true, neededTokens: needed, limitTokens: needed + 1, movedBytes: 100_000 });
  assert.equal(providerSwitchVerdict(measure(), "claude-code", { autoCompactTokens: needed, acceptsImages: true }).reason, "too-large");
  assert.equal(providerSwitchVerdict(measure(), "claude-code", { acceptsImages: true }).reason, "limit-unknown", "a limit not known: not offered");
});

test("how much moved is said roughly, the same in the switch's dialog and its chat line", () => {
  assert.equal(movedTokensText(100_000), "~25k tokens");
  assert.equal(movedTokensText(900), "~1k tokens", "never ~0k");
  for (const kind of ["claude-code", "codex-cli", "gemini-cli", "grok-cli"] as const) {
    const needed = providerSwitchTokenEstimate(measure({ textBytes: 10_000_000 }), kind);
    assert.ok(needed / 1_000 > Number.parseInt(movedTokensText(10_000_000).slice(1), 10), `${kind}: never more than the size its fit was judged by`);
  }
});

test("pictures, long results and the request cap each keep a model out, before its size", () => {
  const limits = { autoCompactTokens: 10_000_000, acceptsImages: true };
  assert.equal(providerSwitchVerdict(measure({ images: 1, imageBytes: 10 }), "codex-cli", { ...limits, acceptsImages: false }).reason, "images-not-accepted");
  assert.equal(providerSwitchVerdict(measure(), "codex-cli", { ...limits, acceptsImages: false }).available, true, "no pictures: no matter");
  assert.equal(providerSwitchVerdict(measure({ longestToolResultBytes: 40_001 }), "codex-cli", { ...limits, maxToolResultBytes: 40_000 }).reason, "result-too-long");
  const cap = { ...limits, picturesDroppedAboveBytes: 1_000_000 };
  assert.equal(providerSwitchVerdict(measure({ images: 1, imageBytes: 676_000 }), "grok-cli", cap).reason, "images-too-large", "text and base64 pictures together");
  assert.equal(providerSwitchVerdict(measure({ images: 1, imageBytes: 600_000 }), "grok-cli", cap).available, true);
  const types = (imageTypes: string[]) => providerSwitchVerdict(measure({ images: 2, imageTypes }), "grok-cli", { ...limits, imageTypes: ["image/png"] });
  assert.equal(types(["image/png"]).available, true);
  assert.equal(types(["image/png", "image/gif"]).reason, "images-not-accepted", "a type the target does not keep as it is");
  assert.equal(providerSwitchVerdict(measure({ textBytes: 2_000_000 }), "grok-cli", cap).available, true, "a cap on pictures: without any, no matter");
});

test("every reason reads as plain English, with none of the separators the UI does not use", () => {
  const reasons: Array<ProviderSwitchUnavailableReason | SessionTransferBlockCode> = [
    "too-large", "limit-unknown", "images-not-accepted", "images-too-large", "result-too-long", "format-changed", "target-unsupported",
    "session-missing", "compaction-encrypted", "compaction-pending", "truncated-result", "unsupported-item", "unreadable", "elsewhere", "busy"
  ];
  for (const reason of reasons) {
    const text = providerSwitchReasonText({ reason: reason as ProviderSwitchUnavailableReason, neededTokens: 412_300, limitTokens: 367_000 });
    assert.ok(text && text.length > 10, reason);
    assert.doesNotMatch(text, /[—·]/, reason);
  }
  assert.match(providerSwitchReasonText({ reason: "too-large", neededTokens: 412_300, limitTokens: 367_000 }) ?? "", /413k.*367k/);
});

test("a reply keeps the provider that wrote it after the member switches, and every later one the next", () => {
  const member = {
    kind: "grok-cli" as const,
    providerHistory: [
      { kind: "claude-code" as const, until: "2026-12-18T10:00:00.000Z" },
      { kind: "codex-cli" as const, hostLabel: "Work Codex", until: "2026-12-18T12:00:00.000Z" }
    ]
  };
  assert.deepEqual(memberProviderAt(member, "2026-12-18T09:59:59.000Z"), { kind: "claude-code", hostLabel: undefined });
  assert.deepEqual(memberProviderAt(member, "2026-12-18T10:00:00.000Z"), { kind: "codex-cli", hostLabel: "Work Codex" });
  assert.deepEqual(memberProviderAt(member, "2026-12-18T12:30:00.000Z"), { kind: "grok-cli", hostLabel: undefined });
  assert.deepEqual(memberProviderAt({ kind: "claude-code" }, "2026-12-18T12:30:00.000Z"), { kind: "claude-code", hostLabel: undefined });
});

test("the switch dialog names the inserts and what of them goes not word for word", () => {
  assert.equal(insertsPartsLine({ note: 5, "queued-message": 2, skill: 1, "loaded-tool": 3 }), "2 messages sent while it worked · 1 skill · 3 tools · 5 notes");
  assert.equal(insertsApproximateText({ counts: { note: 5, file: 2 }, approximate: [] }, "Claude Code"), undefined, "all in their words: nothing to say");
  assert.equal(insertsApproximateText({ counts: { note: 1, "web-search": 3, attachment: 1 }, approximate: ["attachment", "web-search", "note"] }, "Claude Code"),
    "Not word for word: the note as Claude Code's record keeps it, searches without their results, the attachment without its content.");
});
