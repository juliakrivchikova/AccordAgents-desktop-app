import { render } from "../chat/render.js";
import { mobileSharedRules } from "../members/avatars.js";
import { canStartChats, hubClient } from "../pairing/hubPairing.js";
import { loadPairing } from "../pairing/pairing.js";
import { renderAwaitingDock } from "./awaitingDock.js";

// A virtual machine's start waiting for confirmation, and a copy of one that
// tried to start (mockups v16 D4, approved by the User on 2026-12-20): cards
// pinned above every composer of a chat, after the chat's own, and on New
// chat, as on the computer (chat-machine-start-cards.tsx), with the
// computer's words (src/shared/machineStartTexts.ts). Read from the server,
// which answers a phone that sees the whole account: Confirm the start, Got
// it, or Remove machine… once it is confirmed in place.

const POLL_MS = 60_000;

const machineStarts = {
  requests: [],
  events: [],
  signature: "",
  /** Answers on their way, by card key; refused ones say why. */
  busy: new Set(),
  errors: new Map(),
  /** Cards asking whether to remove the machine. */
  removing: new Set(),
  /** Answered here: hidden until the server stops listing them. */
  answered: new Set(),
  timer: undefined,
  reading: undefined
};

function refusal(error) {
  try {
    const parsed = JSON.parse(String(error && error.body || ""));
    if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    // Not the server's own words: the error's.
  }
  return "Could not reach the server: " + String(error && error.message || error);
}

/** Reads what waits from the server. A phone paired for one chat has none;
 *  a server from before machines' starts answers 404 and shows none. */
export function refreshMachineStarts() {
  if (machineStarts.reading) return machineStarts.reading;
  machineStarts.reading = (async function () {
    const shared = mobileSharedRules();
    const client = canStartChats(loadPairing()) ? hubClient() : undefined;
    let answer;
    if (client && shared && shared.MACHINE_STARTS_PATH) {
      try {
        answer = await client.getJson(shared.MACHINE_STARTS_PATH, {}, { timeoutMs: 10_000 });
      } catch (error) {
        // Only a server from before machines' starts (404) has none; any
        // other failure keeps what is shown until the next read.
        if (!(error && error.status === 404)) return;
      }
    }
    const requests = Array.isArray(answer && answer.requests)
      ? answer.requests.filter(function (request) { return request && typeof request.requestId === "string" && !request.confirmedAt; }) : [];
    const events = Array.isArray(answer && answer.events)
      ? answer.events.filter(function (event) { return event && typeof event.eventId === "string"; }) : [];
    const listed = new Set(requests.map(startKey).concat(events.map(eventKey)));
    for (const key of Array.from(machineStarts.answered)) if (!listed.has(key)) machineStarts.answered.delete(key);
    machineStarts.requests = requests;
    machineStarts.events = events;
    redraw();
  })().finally(function () {
    machineStarts.reading = undefined;
  });
  return machineStarts.reading;
}

/** Reads them now and then every minute while the app is in front; a push
 *  about a machine and coming back to the app read them at once. */
export function startMachineStartsWatch() {
  void refreshMachineStarts();
  if (machineStarts.timer) return;
  machineStarts.timer = setInterval(function () {
    if (document.visibilityState !== "hidden") void refreshMachineStarts();
  }, POLL_MS);
}

function startKey(request) {
  return "machine-start:" + request.requestId;
}

function eventKey(event) {
  return "machine-event:" + event.eventId;
}

/** The cards the dock shows after the chat's own. */
export function machineDockItems() {
  const shown = function (item) { return !machineStarts.answered.has(item.key); };
  return machineStarts.requests.map(function (request) { return { key: startKey(request), machine: { start: request } }; })
    .concat(machineStarts.events.map(function (event) { return { key: eventKey(event), machine: { event: event } }; }))
    .filter(shown);
}

export function machineItemSignature(item) {
  return JSON.stringify([item.machine, machineStarts.busy.has(item.key), machineStarts.errors.get(item.key) || "", machineStarts.removing.has(item.key)]);
}

function redraw() {
  const signature = JSON.stringify(machineDockItems().map(machineItemSignature));
  if (signature === machineStarts.signature) return;
  machineStarts.signature = signature;
  renderAwaitingDock(machineDockItems(), "new-chat-machine-dock");
  void render();
}

async function answer(key, path, body) {
  const client = hubClient();
  if (!client || machineStarts.busy.has(key)) return;
  machineStarts.busy.add(key);
  machineStarts.errors.delete(key);
  redraw();
  try {
    await client.postJson(path, body, { timeoutMs: 15_000 });
    machineStarts.answered.add(key);
    machineStarts.removing.delete(key);
  } catch (error) {
    machineStarts.errors.set(key, refusal(error));
  }
  machineStarts.busy.delete(key);
  redraw();
  void refreshMachineStarts();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function option(label, detail, onClick, extraClass) {
  const button = element("button", "control-card-option" + (extraClass ? " " + extraClass : ""), label);
  button.type = "button";
  if (detail) button.append(element("span", "control-card-option-detail", detail));
  button.addEventListener("click", onClick);
  return button;
}

function setRemoving(key, on) {
  if (on) machineStarts.removing.add(key);
  else machineStarts.removing.delete(key);
  machineStarts.errors.delete(key);
  redraw();
}

/** The card (D4): what it is and whose, the question, what is known of the
 *  start, and the two answers; «Remove machine…» asks first, in place. */
export function machineCardElement(item) {
  const shared = mobileSharedRules();
  const start = item.machine.start;
  const subject = start || item.machine.event;
  const card = element("article", "control-card machine-card");
  card.dataset.machineCard = start ? "start" : "event";
  const busy = machineStarts.busy.has(item.key);
  if (busy) card.classList.add("is-on-its-way");
  const head = element("div", "control-card-head");
  head.append(element("span", "control-card-title", start ? "Machine start" : "Machine"),
    element("span", "control-card-who", subject.machineName + " · Remote VM"));
  card.append(head);
  const options = element("div", "control-card-options");
  if (machineStarts.removing.has(item.key)) {
    card.append(element("p", "control-card-summary machine-card-question", shared.machineRemoveTitle(subject.machineName)),
      element("p", "control-card-summary machine-card-facts", shared.machineRemoveDescription(true, subject.online === true)));
    options.append(
      option("Remove", "", function () { void answer(item.key, shared.MACHINE_STARTS_REMOVE_PATH, { deviceId: subject.deviceId }); }, "is-danger"),
      option("Cancel", "", function () { setRemoving(item.key, false); }));
  } else {
    card.append(element("p", "control-card-summary", start ? shared.machineStartTitle(subject.machineName) : shared.machineCopyTitle(subject.machineName)),
      element("p", "control-card-summary machine-card-facts", start ? startFacts(shared, start) : shared.machineClock(subject.at) + " from " + subject.address + ". " + shared.MACHINE_COPY_EXPLAINED));
    options.append(
      start
        ? option(shared.MACHINE_START_CONFIRM, "", function () { void answer(item.key, shared.MACHINE_STARTS_CONFIRM_PATH, { requestId: start.requestId, startHash: start.startHash }); })
        : option(shared.MACHINE_EVENT_GOT_IT, "", function () { void answer(item.key, shared.MACHINE_STARTS_DISMISS_PATH, { eventId: subject.eventId }); }),
      option(shared.MACHINE_REMOVE_OPTION, shared.MACHINE_REMOVE_DETAIL, function () { setRemoving(item.key, true); }));
  }
  for (const button of options.querySelectorAll("button")) button.disabled = busy;
  card.append(options);
  const failed = machineStarts.errors.get(item.key);
  if (failed) card.append(element("p", "control-card-state machine-card-error", failed));
  return card;
}

/** One line under the question, as the mockup's: where the start came from
 *  (a new network said so), when the machine last read the server, and that
 *  its disk waits for the answer. */
function startFacts(shared, start) {
  const facts = shared.machineStartFacts(start);
  const network = facts.newNetwork === undefined ? "" : " · a new network" + (facts.newNetwork ? " " + facts.newNetwork : "");
  return facts.requested + network + "." + (facts.lastSeen ? " " + facts.lastSeen + "." : "") + " " + shared.MACHINE_START_SHORT;
}
