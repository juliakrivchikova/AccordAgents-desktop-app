/**
 * Which member turns are in progress, worked out from what the server
 * already delivered: the timeline rows the phone stored and the members'
 * messages its chat list names. The members sheet opens a running member on
 * its turn in progress with it, the message the desktop opens
 * (runningMessageForParticipant in src/shared/chatRunningMessage.ts).
 *
 * Whether the chat list came after a run reached the phone is decided on this
 * phone's clock only: `receivedAt` (when a row first arrived here in its
 * current state) against `chatListAt`. Ordering uses the desktop's
 * `createdAt`.
 *
 * Kept free of the DOM and of storage so it can be exercised with plain node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AccordMobileRunningTurns = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  // How long after the desktop's chat list a run may have started and still
  // be one that list could not have known about.
  const STALE_RUN_GRACE_MS = 60 * 1000;

  function timeValue(iso) {
    const value = Date.parse(iso || "");
    return Number.isFinite(value) ? value : 0;
  }

  function handleOf(entry) {
    return typeof entry.participantLabel === "string" ? entry.participantLabel.trim() : "";
  }

  // Phone clock: when this phone got the row in its current state. Rows kept
  // from before the phone recorded it fall back to the desktop's stamp.
  function receivedAt(entry) {
    return entry.receivedAt || entry.createdAt;
  }

  function newestFirst(left, right) {
    return timeValue(right.at) - timeValue(left.at) || String(right.key).localeCompare(String(left.key));
  }

  /**
   * @param {object} input
   * @param {Array} input.entries stored timeline rows (any chat)
   * @param {Array} input.chats the chat list the server last sent; only chats
   *   in it are looked at
   * @param {string} [input.chatListAt] when this phone got that chat list, on
   *   its own clock
   * @param {function(string): boolean} [input.isRunSettled] runs this phone saw end
   * @param {function(string): boolean} [input.isRunKnownLive] runs this phone
   *   itself knows are going (commanded on a machine directly)
   * @returns {Array} one row per run and member in progress, newest first:
   *   its chat, member, run, start, and the member's turn in progress
   *   (`openMessageId`, `openThreadRootId`) when it names a member
   */
  function runningTurns(input) {
    const isRunSettled = typeof input.isRunSettled === "function" ? input.isRunSettled : function () { return false; };
    const isRunKnownLive = typeof input.isRunKnownLive === "function" ? input.isRunKnownLive : function () { return false; };
    const chatsById = new Map();
    for (const chat of Array.isArray(input.chats) ? input.chats : []) {
      if (chat && typeof chat.id === "string") chatsById.set(chat.id, chat);
    }
    // The server's chat list says whether a chat has a run going. A row still
    // "in progress" that reached this phone well before a list saying nothing
    // runs there is a run the phone never saw end (the desktop restarted, a
    // terminal was missed). Both times are this phone's.
    const chatListAt = timeValue(input.chatListAt);
    const endedSinceStarted = function (entry) {
      if (entry.runId && isRunKnownLive(entry.runId)) return false;
      const chat = chatsById.get(entry.conversationId);
      return Boolean(chat) && chat.running !== true && chatListAt > 0 &&
        chatListAt - timeValue(receivedAt(entry)) > STALE_RUN_GRACE_MS;
    };
    const entries = (Array.isArray(input.entries) ? input.entries : []).filter(function (entry) {
      return entry && typeof entry === "object" &&
        entry.role === "participant" &&
        typeof entry.conversationId === "string" && entry.conversationId &&
        chatsById.has(entry.conversationId);
    });

    // The rows the chat itself draws as in progress. A run can be described by
    // an early "Running..." row that names nobody and by a row that names the
    // member; the member's row wins.
    const runs = new Map();
    // The member's turn in progress: posts the member made during the turn
    // are newer than it; a later turn waits behind it, and nothing on the
    // phone says which one waits, so the turn started first is the one in
    // progress. A member's turns run one after another, so a turn this phone
    // still holds as running is over once the member finished a later turn
    // or posted from one: it is not taken, whatever this phone missed.
    const pendingByMember = new Map();
    const laterTurnTimesByMember = new Map();
    for (const entry of entries) {
      const memberKey = entry.conversationId + "\u0000" + handleOf(entry).toLowerCase();
      if (entry.status === "done" && entry.runId && handleOf(entry)) {
        const times = laterTurnTimesByMember.get(memberKey) || [];
        times.push({ runId: entry.runId, at: timeValue(entry.createdAt) });
        laterTurnTimesByMember.set(memberKey, times);
      }
      if (entry.status !== "pending") continue;
      if (entry.runId && isRunSettled(entry.runId)) continue;
      if (endedSinceStarted(entry)) continue;
      if (handleOf(entry)) {
        const pending = pendingByMember.get(memberKey) || [];
        pending.push(entry);
        pendingByMember.set(memberKey, pending);
      }
      const runKey = entry.conversationId + "\u0000" + (entry.runId || entry.mobileEventId || entry.id);
      const group = runs.get(runKey) || new Map();
      const groupMemberKey = handleOf(entry).toLowerCase();
      const existing = group.get(groupMemberKey);
      if (!existing || timeValue(entry.createdAt) > timeValue(existing.createdAt)) {
        group.set(groupMemberKey, entry);
      }
      runs.set(runKey, group);
    }
    const inProgressByMember = new Map();
    for (const [memberKey, pending] of pendingByMember) {
      const laterTurns = laterTurnTimesByMember.get(memberKey) || [];
      let inProgress;
      for (const entry of pending) {
        const at = timeValue(entry.createdAt);
        if (laterTurns.some(function (turn) { return turn.runId !== entry.runId && at > 0 && turn.at > at; })) continue;
        // An unknown start time cannot claim to be first.
        if (!inProgress || (at > 0 && (timeValue(inProgress.createdAt) === 0 || at < timeValue(inProgress.createdAt)))) {
          inProgress = entry;
        }
      }
      if (inProgress) inProgressByMember.set(memberKey, inProgress);
    }
    const running = [];
    for (const group of runs.values()) {
      const named = Array.from(group.entries()).filter(function (pair) { return pair[0] !== ""; });
      const rows = named.length > 0 ? named.map(function (pair) { return pair[1]; }) : Array.from(group.values());
      for (const entry of rows) {
        // A member's row opens its turn in progress, else its own message;
        // a row that names nobody names no turn to open.
        const inProgress = handleOf(entry)
          ? inProgressByMember.get(entry.conversationId + "\u0000" + handleOf(entry).toLowerCase()) || entry
          : undefined;
        const openMessageId = inProgress ? inProgress.messageId || inProgress.sourceId : undefined;
        running.push({
          key: "run:" + entry.conversationId + ":" + (entry.runId || entry.id) + ":" + handleOf(entry).toLowerCase(),
          conversationId: entry.conversationId,
          handle: handleOf(entry),
          at: entry.createdAt,
          runId: entry.runId,
          ...(openMessageId ? { openMessageId: openMessageId, openThreadRootId: inProgress.threadRootId || undefined } : {})
        });
      }
    }
    // An early row that names nobody, left beside a member's row in the same
    // chat, is the same work seen before routing picked the member.
    const namedChats = new Set(running.filter(function (row) { return row.handle; }).map(function (row) { return row.conversationId; }));
    for (let index = running.length - 1; index >= 0; index -= 1) {
      if (!running[index].handle && namedChats.has(running[index].conversationId)) running.splice(index, 1);
    }
    running.sort(newestFirst);
    return running;
  }

  return {
    runningTurns: runningTurns
  };
});
