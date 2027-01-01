import assert from "node:assert/strict";
import test from "node:test";
import {
  APP_ARTIFACT_DRAFT_LIST_TOOL,
  APP_ARTIFACT_DRAFT_READ_TOOL,
  APP_ARTIFACT_DRAFT_REPLACE_TOOL,
  APP_ARTIFACT_DRAFT_SAVE_TOOL,
  APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL,
  APP_ARTIFACT_DRAFT_SUBMIT_TOOL,
  APP_ARTIFACT_DRAFT_WITHDRAW_TOOL,
  APP_ARTIFACT_CREATE_TOOL,
  APP_ARTIFACT_PUBLISH_TOOL,
  APP_ARTIFACT_SET_ARCHIVED_TOOL,
  artifactToolDefinitions,
  APP_ARTIFACT_READ_TOOL, AppMcpService, appMcpToolDefinitionsForCapabilities, appMcpToolNamesForCapabilities, autoPreauthorizedAppMcpToolNames
} from "./appMcp";
import { appMcpParts } from "./appMcp/test/appMcpParts";
import { signersOfNewPaper, validateArtifactCreateToolRequest, validateArtifactPublishToolRequest } from "./artifactToolRequest";

interface ToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

test("draft MCP tools expose lifecycle operations without caller-controlled identity", () => {
  const definitions = artifactToolDefinitions() as ToolDefinition[];
  const expected = [
    APP_ARTIFACT_DRAFT_LIST_TOOL,
    APP_ARTIFACT_DRAFT_READ_TOOL,
    APP_ARTIFACT_DRAFT_SAVE_TOOL,
    APP_ARTIFACT_DRAFT_SUBMIT_TOOL,
    APP_ARTIFACT_DRAFT_REPLACE_TOOL,
    APP_ARTIFACT_DRAFT_WITHDRAW_TOOL,
    APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL,
    APP_ARTIFACT_PUBLISH_TOOL,
    APP_ARTIFACT_SET_ARCHIVED_TOOL
  ];
  for (const name of expected) {
    const definition = definitions.find((candidate) => candidate.name === name);
    assert.ok(definition, `missing ${name}`);
    const schema = JSON.stringify(definition.inputSchema);
    assert.doesNotMatch(schema, /"actor"/);
    assert.doesNotMatch(schema, /"author"/);
  }

  const save = definitions.find((candidate) => candidate.name === APP_ARTIFACT_DRAFT_SAVE_TOOL);
  assert.match(JSON.stringify(save?.inputSchema), /"operationId"/);
  assert.match(JSON.stringify(save?.inputSchema), /"readers"/);
  assert.match(save?.description ?? "", /then submit it with app_paper_proposal_submit/);
  const publish = definitions.find((candidate) => candidate.name === APP_ARTIFACT_PUBLISH_TOOL);
  assert.match(JSON.stringify(publish?.inputSchema), /"sources"/);
  assert.match(JSON.stringify(publish?.inputSchema), /"requiredSigners"/);

  const create = definitions.find((candidate) => candidate.name === APP_ARTIFACT_CREATE_TOOL);
  const createSchema = JSON.stringify(create?.inputSchema);
  assert.match(createSchema, /"if".*"collecting_drafts"/);
  assert.match(createSchema, /"then".*"operationId"/);
  assert.match(createSchema, /"else".*"content"/);
  assert.match(createSchema, /"then".*"not".*"content".*"note"/);
  assert.match(createSchema, /"else".*"not".*"allowedDraftAuthors".*"operationId"/);

  const replace = definitions.find((candidate) => candidate.name === APP_ARTIFACT_DRAFT_REPLACE_TOOL);
  assert.match(replace?.description ?? "", /The old one stays until you submit the new one with app_paper_proposal_submit/);

  const archive = definitions.find((candidate) => candidate.name === APP_ARTIFACT_SET_ARCHIVED_TOOL);
  assert.match(JSON.stringify(archive?.inputSchema), /"archived"/);
  assert.match(archive?.description ?? "", /without deleting/i);
});

test("create dispatch validation rejects mixed lifecycle fields", () => {
  assert.match(validateArtifactCreateToolRequest({
    initialState: "collecting_drafts",
    content: "unexpected"
  }) ?? "", /content/);
  assert.match(validateArtifactCreateToolRequest({
    initialState: "collecting_drafts",
    note: "unexpected"
  }) ?? "", /note/);
  assert.match(validateArtifactCreateToolRequest({
    initialState: "published",
    operationId: "unexpected"
  }) ?? "", /operationId/);
  assert.match(validateArtifactCreateToolRequest({ initialState: "unknown" }) ?? "", /initialState/);
  assert.equal(validateArtifactCreateToolRequest({ initialState: "collecting_drafts", signable: true }), undefined, "the schema asks every call for it");
  assert.equal(validateArtifactCreateToolRequest({ content: "v1" }), undefined);
});

test("a member publishes a version only with words of it for the User", () => {
  assert.match(validateArtifactPublishToolRequest({ artifactId: "a" }) ?? "", /note/);
  assert.match(validateArtifactPublishToolRequest({ artifactId: "a", note: " " }) ?? "", /note/);
  assert.equal(validateArtifactPublishToolRequest({ artifactId: "a", note: "Friday, in the office" }), undefined);
  assert.deepEqual([undefined, ["user"], ["@User", "@Main"], ["a1", "a2"]].map((named) => signersOfNewPaper(named, "main")), [undefined, ["user", "main"], ["@User", "@Main"], ["a1", "a2"]], "who signs with the User: the author too");
});

test("the old names of the paper tools are listed only to a session from before the rename, and a call by one works for anyone", async () => {
  const isOld = (name: string) => name.startsWith("app_artifact_");
  assert.deepEqual(appMcpToolNamesForCapabilities([]).filter(isOld), []);
  const names = appMcpToolNamesForCapabilities(["papers.old-names"]);
  assert.equal(names.filter(isOld).length, artifactToolDefinitions().length - 2, "two tools came after the rename");
  assert.ok(["app_artifact_read", "app_artifact_draft_save", "app_paper_read", "app_paper_proposal_save"].every((name) => names.includes(name)));
  assert.ok(autoPreauthorizedAppMcpToolNames(names).includes("app_artifact_read"), "nothing is asked for it that is not asked for the tool itself");
  const listed = appMcpToolDefinitionsForCapabilities(["papers.old-names"]).filter(({ name }) => isOld(name));
  assert.ok(JSON.stringify(listed).length < 7_000, `${JSON.stringify(listed).length} characters`);

  const called: unknown[] = [];
  const appMcp = new AppMcpService();
  appMcp.setArtifactToolHandler(async (_actor, name, args) => { called.push([name, args]); return { ok: true }; });
  const actor = { conversationId: "c", participantId: "p", roleConfigId: "r", roleConfigVersion: 1, capabilities: [] };
  for (const name of ["app_artifact_read", "app_artifact_draft_list"]) await appMcpParts(appMcp).toolCalls.callTool(actor, { name, arguments: { name: "Plan" } });
  assert.deepEqual(called, [[APP_ARTIFACT_READ_TOOL, { name: "Plan" }], [APP_ARTIFACT_DRAFT_LIST_TOOL, { name: "Plan" }]]);
});
