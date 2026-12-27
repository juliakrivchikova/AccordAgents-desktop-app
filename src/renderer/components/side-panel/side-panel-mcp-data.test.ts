import assert from "node:assert/strict";
import test from "node:test";

import type { ChatParticipant, Conversation } from "../../../shared/types";
import { buildSidePanelMcpSummary, classifyMcpServerStatus } from "./side-panel-mcp-data";

function participant(id: string, handle: string, kind: ChatParticipant["kind"]): ChatParticipant {
  return { id, handle, roleConfigId: "role-1", kind };
}

test("buildSidePanelMcpSummary normalizes Codex ready -> connected, avoids false Mixed, uses provider label for main session, and flags uninstrumented CLIs", () => {
  assert.deepEqual(classifyMcpServerStatus(undefined), { normalizedStatus: "unknown", statusLabel: "Reported" });
  assert.deepEqual(classifyMcpServerStatus("ready"), { normalizedStatus: "connected", statusLabel: "Connected" });
  assert.deepEqual(classifyMcpServerStatus("authenticationRequired"), { normalizedStatus: "needs-auth", statusLabel: "Needs auth" });
  assert.deepEqual(classifyMcpServerStatus("starting"), { normalizedStatus: "pending", statusLabel: "Pending" });
  assert.deepEqual(classifyMcpServerStatus("notStarted"), { normalizedStatus: "pending", statusLabel: "Pending" });
  assert.deepEqual(classifyMcpServerStatus("disabled"), { normalizedStatus: "disabled", statusLabel: "Disabled" });
  assert.deepEqual(classifyMcpServerStatus("cancelled"), { normalizedStatus: "failed", statusLabel: "Cancelled" });
  assert.deepEqual(classifyMcpServerStatus("custom-beta"), { normalizedStatus: "unknown", statusLabel: "custom-beta" });

  const participants: ChatParticipant[] = [
    participant("p-claude", "main", "claude-code"),
    participant("p-codex", "codex", "codex-cli"),
    participant("p-stale", "switched", "codex-cli"),
    participant("p-agy", "agy", "gemini-cli")
  ];
  const conversation: Pick<Conversation, "metadata"> = {
    metadata: {
      mainSessionParticipantId: "p-claude",
      agentToolSurfaceByParticipant: {
        "p-claude": {
          source: "claude-code",
          updatedAt: "2026-12-20T10:00:00.000Z",
          moreServers: 2,
          mcpServers: [
            { name: "Accord_Agents", status: "connected" },
            { name: "linear", status: "connected", toolCount: 5 },
            { name: "context7", status: "connected" },
            { name: "Sentry", status: "failed" },
            { name: "sentry", status: "connected" }
          ]
        },
        "p-codex": {
          source: "codex-cli",
          updatedAt: "2026-12-20T10:05:00.000Z",
          moreServers: 2,
          mcpServers: [
            { name: "linear", status: "authenticationRequired" },
            { name: "context7", status: "ready" },
            { name: "bare" }
          ]
        },
        "p-stale": {
          source: "claude-code",
          updatedAt: "2026-12-20T09:00:00.000Z",
          mcpServers: [{ name: "stale-server", status: "failed" }]
        }
      }
    }
  };

  const summary = buildSidePanelMcpSummary(conversation, participants, (id) => id === "p-codex" ? "Custom title" : "");
  assert.equal(summary.hasAnyReport, true);
  assert.equal(summary.omittedServers, 2, "uses max rather than double-counting across participants");
  assert.equal(summary.latestUpdatedAt, "2026-12-20T10:05:00.000Z");
  assert.deepEqual(summary.uninstrumentedProviders, ["gemini-cli"]);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.needsAuthCount, 1);
  assert.equal(summary.connectedCount, 1);
  assert.deepEqual(
    summary.servers.map((server) => [server.name, server.status, server.statusLabel, server.members.length]),
    [
      ["Sentry", "failed", "Failed", 1],
      ["linear", "mixed", "Mixed", 2],
      ["context7", "connected", "Connected", 2],
      ["bare", "unknown", "Reported", 1]
    ]
  );
  const context7 = summary.servers.find((server) => server.name === "context7")!;
  assert.equal(context7.members[0]?.label, "Claude Code", "uses provider label instead of literal Main session");
  assert.equal(context7.members[0]?.updatedAt, "2026-12-20T10:00:00.000Z");
  assert.equal(context7.members[1]?.label, "Custom title");
  assert.equal(context7.members[1]?.updatedAt, "2026-12-20T10:05:00.000Z");
});

test("buildSidePanelMcpSummary tells connectors, servers and plugins apart, and opens Codex's one server for ChatGPT apps", () => {
  const participants = [participant("p-claude", "main", "claude-code"), participant("p-codex", "sub", "codex-cli")];
  const summary = buildSidePanelMcpSummary({
    metadata: {
      agentToolSurfaceByParticipant: {
        "p-claude": {
          source: "claude-code", updatedAt: "2026-12-22T10:00:00.000Z",
          mcpServers: [
            { name: "claude.ai Figma", status: "connected", toolCount: 60 },
            { name: "claude.ai Prism MCP", status: "connected" },
            { name: "plugin:acme:docs", status: "connected" }
          ]
        },
        "p-codex": {
          source: "codex-cli", updatedAt: "2026-12-22T10:00:00.000Z",
          mcpServers: [
            { name: "codex_apps", status: "connected", toolCount: 387, apps: [{ name: "Figma", toolCount: 64 }, { name: "Vercel", toolCount: 323 }] },
            { name: "figma", status: "authenticationRequired" },
            { name: "xcodebuildmcp", status: "connected", plugin: "build-ios-apps@openai" }
          ]
        }
      }
    }
  }, participants);
  assert.deepEqual(summary.servers.map((server) => [server.kind, server.name, server.status, server.members.length]), [
    ["server", "figma", "needs-auth", 1],
    ["plugin", "docs", "connected", 1],
    ["connector", "Figma", "connected", 2],
    ["connector", "Prism MCP", "connected", 1],
    ["connector", "Vercel", "connected", 1],
    ["plugin", "xcodebuildmcp", "connected", 1]
  ]);
});

test("buildSidePanelMcpSummary keeps servers that only look alike apart: another config name, another plugin", () => {
  const participants = [participant("p-claude", "main", "claude-code"), participant("p-codex", "sub", "codex-cli")];
  const updatedAt = "2026-12-22T10:00:00.000Z";
  const summary = buildSidePanelMcpSummary({
    metadata: {
      agentToolSurfaceByParticipant: {
        "p-claude": {
          source: "claude-code", updatedAt,
          mcpServers: [
            { name: "plugin:company:docs", status: "connected" },
            { name: "plugin:internal:docs", status: "failed" },
            { name: "dev-tools", status: "connected" },
            { name: "dev_tools", status: "failed" },
            { name: "claude.ai Prism MCP", status: "connected" }
          ]
        },
        "p-codex": {
          source: "codex-cli", updatedAt,
          mcpServers: [
            { name: "docs", status: "connected", plugin: "company@openai" },
            { name: "codex_apps", status: "connected", apps: [{ name: "prism_mcp" }] }
          ]
        }
      }
    }
  }, participants);
  assert.deepEqual(summary.servers.map((server) => [server.kind, server.name, server.status, server.members.length]), [
    ["server", "dev_tools", "failed", 1],
    ["plugin", "docs (internal)", "failed", 1],
    ["server", "dev-tools", "connected", 1],
    ["plugin", "docs (company)", "connected", 2],
    ["connector", "Prism MCP", "connected", 2]
  ]);
});
