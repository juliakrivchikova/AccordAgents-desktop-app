import assert from "node:assert/strict";
import test from "node:test";
import type { ChatWindowPacket, Conversation, ConversationUpdate } from "../../../shared/types";
import { ChatWindowUpdates } from "../chatWindowUpdates";
import { OPEN_WINDOW_RETRIES, registerConversationsIpc } from "./conversationsIpc";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
type Packet = ConversationUpdate | ChatWindowPacket;

function chat(id: string, token: number): Conversation {
  return {
    id, kind: "chat", title: "Busy chat", createdAt: "2026-12-07T00:00:00.000Z", updatedAt: `2026-12-07T00:00:${String(token % 60).padStart(2, "0")}.000Z`,
    messages: [{ id: `m-${token}`, role: "user", content: `read ${token}`, createdAt: "2026-12-07T00:00:00.000Z" }],
    findings: [], metadata: {}
  } as unknown as Conversation;
}

function packetRevision(packet: Packet): number | undefined {
  return "windowRevision" in packet ? packet.update.revision : packet.revision;
}

/** A desktop whose chat gets an update during reads of its window, as a chat
 *  a busy machine member saves several times a second does. Every read can
 *  also come with a new save token (another save landed before it). */
function busyDesktop(options: { updateDuringReads: number; ownershipNeedsCheck?: boolean }) {
  const windows = new ChatWindowUpdates();
  const handlers = new Map<string, Handler>();
  const ipc = {
    handle: (channel: string, handler: Handler) => { handlers.set(channel, handler); },
    on: () => undefined
  };
  const packets: Packet[] = [];
  let reads = 0;
  let checks = 0;
  const desktopApp = {
    chatWindowUpdates: windows,
    mainWindow: undefined,
    storageService: {
      async openConversation(id: string) {
        reads += 1;
        const conversation = chat(id, reads);
        if (reads <= options.updateDuringReads) {
          windows.queue(conversation, conversation, packet => { packets.push(packet); });
          // A finished run flushes its chat at once (publishDesktopProgress).
          windows.flush(id);
        }
        return {
          conversation,
          messagePage: { totalMessages: 1, hasMoreBefore: false, oldestSequence: 0, newestSequence: 0 },
          saveToken: `token-${reads}`,
          pendingRecovery: false,
          pendingReplyRunIds: []
        };
      }
    },
    chatService: {
      settleForConversationRead: async () => undefined,
      checkOpened: async () => { checks += 1; return options.ownershipNeedsCheck === true; },
      backfillSessionsTaskTitles: async () => undefined,
      maintainOpened: async () => undefined,
      noteOpened: () => undefined
    }
  };
  registerConversationsIpc(desktopApp as never, ipc as never);
  const open = (id: string) => handlers.get("conversations:open")!({}, id, 80, true) as Promise<{ conversation: Conversation; revision?: number } | undefined>;
  return { open, packets, reads: () => reads, checks: () => checks };
}

test("a chat updated during every read of its window opens after a bounded number of reads, with the last read's updates after it", { timeout: 5_000 }, async () => {
  const desktop = busyDesktop({ updateDuringReads: Number.POSITIVE_INFINITY });
  const opened = await desktop.open("busy");
  assert.ok(opened, "the window is returned");
  assert.equal(typeof opened.revision, "number");
  assert.equal(desktop.reads(), OPEN_WINDOW_RETRIES + 1, "retries stop after the limit; the last read is returned");
  assert.equal(opened.conversation.messages[0]?.id, `m-${desktop.reads()}`, "the newest read is the one returned");
  // The renderer drops early updates at or below the window's revision: the
  // update that came during the last read must go after the window.
  const last = desktop.packets.at(-1);
  assert.ok(last, "the update from the last read was sent");
  assert.ok(packetRevision(last)! > opened.revision!, `held update ${packetRevision(last)} goes after window ${opened.revision}`);
  assert.equal(desktop.packets.length, desktop.reads(), "every update was sent once, none is left held");
});

test("a busy chat whose ownership needs a check is checked on its last read without another read", { timeout: 5_000 }, async () => {
  const desktop = busyDesktop({ updateDuringReads: Number.POSITIVE_INFINITY, ownershipNeedsCheck: true });
  const opened = await desktop.open("busy-owned");
  assert.ok(opened, "the window is returned");
  assert.equal(desktop.reads(), OPEN_WINDOW_RETRIES + 1);
  assert.equal(desktop.checks(), 1, "the last read was checked");
});

test("a chat with a new save token on every read is checked on each read and still opens after a bounded number of reads", { timeout: 5_000 }, async () => {
  const desktop = busyDesktop({ updateDuringReads: 0, ownershipNeedsCheck: true });
  const opened = await desktop.open("owned");
  assert.ok(opened, "the window is returned");
  assert.equal(desktop.reads(), OPEN_WINDOW_RETRIES + 1);
  assert.equal(desktop.checks(), desktop.reads(), "every new save token is checked, the last one too");
});

test("a chat updated during one read is read again and opens with the newer read", { timeout: 5_000 }, async () => {
  const desktop = busyDesktop({ updateDuringReads: 1 });
  const opened = await desktop.open("quiet");
  assert.equal(desktop.reads(), 2);
  assert.equal(opened?.conversation.messages[0]?.id, "m-2");
  assert.ok(packetRevision(desktop.packets[0]!)! < opened!.revision!, "an update before a clean read goes before its window");
});
