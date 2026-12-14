import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatParticipant, ChatParticipantConfig } from "../../../shared/types";
import type { AddableSavedParticipantConfig } from "./chat-participant-drafts";
import { ChatParticipantMenuView, type ChatParticipantMenuViewProps } from "./chat-participant-menu-view";
import { DREW, GERA } from "./chat-sessions-fixtures.test";

// The classic view's members menu, which chats made before the main session
// keep (the User, 2026-11-29 and 2026-12-14). Why a saved member cannot run
// where it is set to is worked out by addableSavedParticipantConfigs
// (chat-participant-drafts.test.ts); here the menu acts on that reason.

const noop = (): void => undefined;
const SIGN_IN_REASON = "Claude Code requires sign-in on this computer.";
const savedMember = (id: string, handle: string): ChatParticipantConfig =>
  ({ id, handle, roleConfigId: "engineer", kind: "claude-code", behaviorRuleIds: [], updatedAt: "2026-11-20T10:00:00.000Z" }) as unknown as ChatParticipantConfig;
const CANNOT_RUN_HERE = savedMember("saved-claude", "claude");
const CAN_RUN = savedMember("saved-ready", "ready");

function menuProps(participants: ChatParticipant[], saved: AddableSavedParticipantConfig[], calls: string[]): ChatParticipantMenuViewProps {
  return {
    participants,
    participantHasRunById: new Map(),
    draft: "",
    busyParticipantIds: new Set(),
    participantStatusById: new Map(),
    addParticipantEditor: null,
    savedParticipants: saved,
    hasSavedParticipantConfigs: saved.length > 0,
    renderParticipantAvatar: () => null,
    renderSavedParticipantAvatar: () => null,
    participantRoleLabel: () => "Engineer",
    participantRoleArchived: () => false,
    participantRoleDefaults: () => undefined,
    savedParticipantRoleLabel: () => "Engineer",
    savedParticipantSummary: () => "Claude Code",
    onDraftChange: noop,
    onAddParticipant: noop,
    onAddSavedParticipant: (config) => calls.push(`add ${config.id}`),
    onUpdateParticipantRuntime: noop,
    onCompactParticipant: noop,
    onRestartParticipant: async () => true,
    onStopRestart: noop,
    onRemoveParticipant: (participantId) => calls.push(`remove ${participantId}`),
    onJumpToParticipantLastMessage: noop
  };
}

async function openMenu(props: ChatParticipantMenuViewProps) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><ChatParticipantMenuView {...props} /></TooltipProvider>));
  await act(async () => { host.querySelector<HTMLButtonElement>("[data-testid=\"chat-participants-trigger\"]")!.click(); });
  const popover = document.querySelector<HTMLElement>("[data-testid=\"chat-participants-popover\"]");
  assert.ok(popover, "the members menu opens");
  return {
    popover,
    button: (label: string): HTMLButtonElement => {
      const found = [...popover.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label);
      assert.ok(found, label);
      return found;
    },
    close: async (): Promise<void> => {
      await act(async () => root.unmount());
      host.remove();
    }
  };
}

test("a saved member that cannot run where it is set to shows why and cannot be added; one that can is added", async () => {
  const calls: string[] = [];
  const menu = await openMenu(menuProps([DREW, GERA], [
    { config: CANNOT_RUN_HERE, invalidReason: SIGN_IN_REASON },
    { config: CAN_RUN }
  ], calls));
  try {
    await act(async () => { menu.button("Add a saved member").click(); });
    const rows = [...menu.popover.querySelectorAll<HTMLElement>("strong")]
      .filter((name) => name.textContent?.startsWith("@"))
      .map((name) => name.closest("div")!);
    const rowOf = (handle: string): HTMLElement => rows.find((row) => row.querySelector("strong")?.textContent === `@${handle}`)!;
    const addOf = (handle: string): HTMLButtonElement => rowOf(handle).querySelector<HTMLButtonElement>("button")!;

    assert.match(rowOf("claude").textContent ?? "", new RegExp(SIGN_IN_REASON.replace(/\./g, "\\.")), "its reason is shown");
    assert.equal(addOf("claude").disabled, true);
    await act(async () => { addOf("claude").click(); });
    assert.deepEqual(calls, [], "nothing is added");

    assert.equal(addOf("ready").disabled, false);
    await act(async () => { addOf("ready").click(); });
    assert.deepEqual(calls, [`add ${CAN_RUN.id}`]);
  } finally {
    await menu.close();
  }
});

test("a member in the chat that can no longer run here can still be taken out of it", async () => {
  // The reason that keeps a saved Claude Code member out (its CLI here is
  // signed out) does not keep this Claude Code member in: nothing about where
  // it runs may stop its removal (participantRemoveDisabledReason).
  const calls: string[] = [];
  const signedOut = { ...GERA, kind: "claude-code" } as ChatParticipant;
  const menu = await openMenu(menuProps([DREW, signedOut], [{ config: CANNOT_RUN_HERE, invalidReason: SIGN_IN_REASON }], calls));
  try {
    const remove = menu.button("Remove @gera from chat");
    assert.equal(remove.disabled, false);
    await act(async () => { remove.click(); });
    assert.deepEqual(calls, [`remove ${signedOut.id}`]);
  } finally {
    await menu.close();
  }
});
