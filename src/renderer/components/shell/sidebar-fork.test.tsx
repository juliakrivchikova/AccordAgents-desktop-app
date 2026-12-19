import assert from "node:assert/strict";
import test from "node:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import type { ConversationSummary } from "../../../shared/types";
import type { ChatForkCheck } from "../chat/use-fork-to-new-chat";
import { SidebarSessionContextMenu, type SidebarChatFork, type SidebarRowSection } from "./sidebar-session-context-menu";

const chat = (id: string, kind: ConversationSummary["kind"] = "chat"): ConversationSummary =>
  ({ id, title: id, kind, createdAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:00.000Z" });

/** Right-clicks a row of the sidebar's chat menu; the Fork item it shows. */
async function forkItemFor(summary: ConversationSummary, chatFork: SidebarChatFork, section: SidebarRowSection = "recent") {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const Menu = (): JSX.Element => {
    const [target, setTarget] = useState<string>();
    return (
      <SidebarSessionContextMenu targetSummary={target ? summary : undefined} targetSection={section} onTargetChange={(next) => setTarget(next?.id)}
        onSetPinned={() => undefined} onArchive={() => undefined} onRequestDelete={() => undefined} chatFork={chatFork}>
        <button type="button" data-conversation-id={summary.id} data-section={section}>{summary.title}</button>
      </SidebarSessionContextMenu>
    );
  };
  await act(async () => { root.render(<Menu />); });
  await act(async () => { container.querySelector("button")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 })); });
  const item = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-testid='session-fork']");
  const close = async () => { await act(async () => { root.unmount(); }); container.remove(); };
  return { item, close };
}

function fakeFork(read: (id: string) => Promise<ChatForkCheck>, openId?: string, openCheck?: ChatForkCheck) {
  const forked: string[] = [], reads: string[] = [];
  const chatFork: SidebarChatFork = { known: (id) => (id === openId ? openCheck : undefined), read: (id) => { reads.push(id); return read(id); },
    fork: (id, participantId) => { forked.push(`${id}/${participantId}`); } };
  return { chatFork, forked, reads };
}

test("Fork in a chat's menu waits disabled for its check, then copies its main session; disabled with the members' reason when it cannot", async () => {
  let resolve!: (check: ChatForkCheck) => void;
  const fake = fakeFork(() => new Promise((done) => { resolve = done; }));
  const menu = await forkItemFor(chat("other"), fake.chatFork);
  assert.equal(menu.item()?.getAttribute("data-disabled"), "", "disabled while it is checked");
  assert.deepEqual(fake.reads, ["other"]);
  await act(async () => { resolve({ participantId: "main-1" }); });
  assert.equal(menu.item()?.hasAttribute("data-disabled"), false);
  await act(async () => { menu.item()!.click(); });
  assert.deepEqual(fake.forked, ["other/main-1"]);
  await menu.close();
  const refused = fakeFork(async () => ({ participantId: "main-1", reason: "Grok sessions cannot be forked from the app yet." }));
  const disabled = await forkItemFor(chat("agy"), refused.chatFork);
  assert.equal(disabled.item()?.getAttribute("data-disabled"), "");
  assert.match(disabled.item()!.textContent ?? "", /Grok sessions cannot be forked from the app yet\./);
  await disabled.close();
});

test("the open chat is judged as shown, without a read; Fork is only for chats that are not archived", async () => {
  const open = fakeFork(async () => assert.fail("no read"), "open", { participantId: "main-1" });
  const menu = await forkItemFor(chat("open"), open.chatFork);
  assert.equal(menu.item()?.hasAttribute("data-disabled"), false);
  await menu.close();
  for (const [summary, section] of [[chat("old", "general"), "recent"], [chat("gone"), "archived"]] as const) {
    const hidden = await forkItemFor(summary, open.chatFork, section);
    assert.equal(hidden.item(), null, `${summary.kind} in ${section}`);
    await hidden.close();
  }
  assert.deepEqual(open.reads, []);
});
