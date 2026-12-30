import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { ChatAppToolApproval, ChatConnectorSignInRequest, ChatParticipant } from "../../../shared/types";
import { ChatConnectorSignInCard } from "./chat-connector-sign-in-card";

// After Connect on a new server's card the sign-in page opens by itself, only
// where Connect was pressed and only when the sign-in can be finished there.

const participants = [{ id: "p-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" }] as unknown as ChatParticipant[];
const RETURNS_HERE = `https://example.com/authorize?redirect_uri=${encodeURIComponent("http://localhost:3118/callback")}`;

function approval(id: string, request: Partial<ChatConnectorSignInRequest>, patch: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval {
  const now = new Date().toISOString();
  return {
    id, conversationId: "chat-1", requesterParticipantId: "p-main", requesterHandle: "main", requesterRoleConfigId: "main-session", toolName: "app_connector_sign_in",
    capability: "permissions.request", status: "pending", summary: "", createdAt: now, updatedAt: now,
    request: { kind: "connectorSignIn", connector: "example", ...request }, ...patch
  } as ChatAppToolApproval;
}

function show(item: ChatAppToolApproval): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<ChatConnectorSignInCard approval={item} request={item.request as ChatConnectorSignInRequest} participants={participants} submitting={false} onRespond={async () => undefined} />);
  });
  return renderer;
}

/** The addresses opened as the sign-in card after `add` is shown. */
async function openedAfter(add: string | undefined, signIn: ChatAppToolApproval): Promise<string[]> {
  const opened: string[] = [];
  (globalThis as { window?: unknown }).window = { consensus: { openExternal: async (url: string) => { opened.push(url); } } };
  if (add) {
    const card = show(approval(add, { action: "add", serverUrl: "https://example.com/mcp", cli: "Claude Code" }));
    const connect = card.root.findAll((node) => node.type === "button" && node.children.includes("Connect"))[0];
    act(() => connect.props.onClick());
  }
  await act(async () => { show(signIn); });
  return opened;
}

test("the sign-in page opens by itself after Connect here, and only then", async () => {
  const signIn = (id: string, after: string): ChatAppToolApproval =>
    approval(id, { action: "sign-in", authUrl: RETURNS_HERE, callbackOnMemberComputer: true, afterApprovalId: after });
  assert.deepEqual(await openedAfter("add-1", signIn("sign-1", "add-1")), [RETURNS_HERE]);
  assert.deepEqual(await openedAfter(undefined, signIn("sign-2", "add-2")), [], "Connect was pressed on another device");
});

test("a member on a machine: its page opens when its return can be pasted here, not when it cannot", async () => {
  const onMachine = { homeMachineId: "m1" };
  const request = { action: "sign-in", callbackOnMemberComputer: true } as const;
  assert.deepEqual(await openedAfter("add-3", approval("sign-3", { ...request, authUrl: RETURNS_HERE, afterApprovalId: "add-3" }, onMachine)), [RETURNS_HERE]);
  const pushed = "https://example.com/authorize?request_uri=urn%3Aexample%3A1";
  assert.deepEqual(await openedAfter("add-4", approval("sign-4", { ...request, authUrl: pushed, afterApprovalId: "add-4" }, onMachine)), []);
});
