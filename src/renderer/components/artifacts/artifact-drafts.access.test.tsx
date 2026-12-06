import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { AccessArtifactForm } from "./artifact-forms";
import { publishedDetail } from "./artifact-drafts.test-helpers";

test("access popover restores owner, signer, label updates and rolls back failed write toggles", async () => {
  const summary = publishedDetail("artifact-a", "Artifact A", "BODY", false).summary;
  summary.owner = "owner";
  summary.contributors = ["drew"];
  summary.labels = ["plan"];
  summary.approval = { state: "unsigned", requiredSigners: ["owner"], signedCurrent: [] };
  const calls: unknown[] = [];
  let succeeds = false;
  const renderer = create(<AccessArtifactForm
    summary={summary}
    members={["owner", "drew", "taylor"]}
    busy={false}
    onSubmit={async (values) => {
      calls.push(values);
      return succeeds;
    }}
  />);

  await act(async () => {
    await renderer.root.findByProps({ "data-testid": "artifact-access-write-taylor" }).props.onClick();
  });
  assert.deepEqual(calls.at(-1), {
    contributors: ["drew", "taylor"]
  });
  assert.equal(renderer.root.findByProps({ "data-testid": "artifact-access-write-taylor" }).props["aria-pressed"], false);

  succeeds = true;
  await act(async () => {
    await renderer.root.findByProps({ "data-testid": "artifact-access-sign-taylor" }).props.onClick();
  });
  assert.deepEqual(calls.at(-1), {
    requiredSigners: ["owner", "taylor"]
  });

  act(() => {
    renderer.root.findByProps({ testId: "artifact-access-owner" }).props.onValueChange("taylor");
    renderer.root.findByProps({ "data-testid": "artifact-access-labels" }).props.onChange({ currentTarget: { value: "plan, qa" } });
  });
  await act(async () => {
    await renderer.root.findByProps({ "data-testid": "artifact-access-save-details" }).props.onClick();
  });
  assert.deepEqual(calls.at(-1), {
    owner: "taylor",
    contributors: ["drew"],
    requiredSigners: ["owner", "taylor"],
    labels: ["plan", "qa"]
  });
});

test("access toggles do not commit unsaved owner or label edits", async () => {
  const summary = publishedDetail("artifact-a", "Artifact A", "BODY", false).summary;
  summary.owner = "owner";
  summary.contributors = ["drew"];
  summary.labels = ["plan"];
  summary.approval = { state: "unsigned", requiredSigners: ["owner"], signedCurrent: [] };
  const calls: unknown[] = [];
  const renderer = create(<AccessArtifactForm
    summary={summary}
    members={["owner", "drew", "taylor"]}
    busy={false}
    onSubmit={async (values) => {
      calls.push(values);
      return true;
    }}
  />);

  act(() => {
    renderer.root.findByProps({ testId: "artifact-access-owner" }).props.onValueChange("taylor");
    renderer.root.findByProps({ "data-testid": "artifact-access-labels" }).props.onChange({ currentTarget: { value: "plan, qa" } });
  });
  await act(async () => {
    await renderer.root.findByProps({ "data-testid": "artifact-access-write-taylor" }).props.onClick();
  });
  assert.deepEqual(calls.at(-1), {
    contributors: ["drew", "taylor"]
  });
});

test("artifact content has an attached copy action and no copy-reference action", () => {
  const detailSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail.tsx"), "utf8");
  const inboxSource = readFileSync(resolve("src/renderer/components/artifacts/draft-inbox.tsx"), "utf8");
  const contentSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-content-surface.tsx"), "utf8");
  assert.match(contentSource, /data-testid="artifact-copy-content"/);
  assert.match(contentSource, /navigator\.clipboard\.writeText\(props\.content\)/);
  assert.match(detailSource, /testId="artifact-draft-content"/);
  assert.match(detailSource, /testId="artifact-version-content"/);
  assert.doesNotMatch(detailSource, /Copy reference|artifactReference/);
  assert.doesNotMatch(detailSource, /ArtifactSourceManifest|Version sources/);
  assert.doesNotMatch(inboxSource, /Copy reference|artifactReference/);
});
