import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { ChatAwaitingItem } from "../../../shared/awaitingItems";
import { setActiveLocale } from "../../../shared/i18n";
import type { ChatMessage, ChatPendingChoice } from "../../../shared/types";
import { ChatAnsweredCardsProvider, useCardSettleClass } from "./chat-answered-cards";
import { ChatChoiceCard } from "./chat-choice-card";
import { formatChatTime } from "./chat-format";

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const ASKED: ChatPendingChoice = {
  id: "choice-1",
  title: "Where to keep folds",
  question: "Should a folded card stay folded on every device?",
  options: [
    { id: "o1", label: "Every device", description: "Folded on the computer, folded on the phone." },
    { id: "o2", label: "This device only" }
  ],
  recommendedOptionId: "o1",
  status: "pending"
} as ChatPendingChoice;

function rendered(choice: ChatPendingChoice) {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<ChatChoiceCard choice={choice} requesterLabel="@taylor" submitting={false} onConfirm={() => undefined} />);
  });
  const root = renderer!.root;
  const byClass = (className: string) => root.findAll((node) => typeof node.props?.className === "string" && node.props.className.split(" ").includes(className));
  return { root, byClass };
}

test("a used choice is one line: its title, then who asked, the answer and when (the User, 2026-11-16)", () => {
  const at = "2026-11-16T17:14:00.000Z";
  const answered = rendered({ ...ASKED, status: "selected", selectedOptionId: "o1", note: "And old cards too.", selectedAt: at });
  assert.equal(answered.byClass("chat-card-row").length, 1);
  assert.equal(textOf(answered.byClass("chat-card-row-preview")[0]!), "Where to keep folds");
  assert.equal(textOf(answered.byClass("chat-card-row-outcome")[0]!), `@taylor · Every device ${formatChatTime(at)}`);
  assert.equal(answered.byClass("chat-choice-option").length, 0, "no options, no question, no buttons");
  assert.doesNotMatch(textOf(answered.root), /Should a folded card|And old cards too|Cancel|Submit/);
  // A click opens it (the User, 2026-12-13): the card as it asked, read-only,
  // the option picked and the recommended one marked, her note, who answered.
  const line = answered.root.find((node) => node.type === "button" && node.props.className === "chat-card-row");
  assert.equal(line.props["aria-expanded"], false);
  act(() => line.props.onClick());
  const body = answered.byClass("chat-used-card-body")[0]!;
  assert.match(textOf(body), /Should a folded card stay folded on every device\?/);
  assert.match(textOf(body), /Folded on the computer, folded on the phone\./, "each option with its description");
  assert.deepEqual(answered.byClass("is-picked").map((node) => textOf(node.find((child) => child.type === "strong"))), ["Every device"]);
  assert.match(textOf(body), /Recommended/);
  assert.match(textOf(body), /NoteAnd old cards too\./, "the note she typed");
  assert.match(textOf(body), new RegExp(`Answered by you · ${formatChatTime(at)}`));
  assert.equal(body.findAll((node) => node.type === "input" || node.type === "textarea" || node.type === "button").length, 0, "read-only");
  act(() => line.props.onClick());
  assert.equal(answered.byClass("chat-used-card-body").length, 0, "a second click folds it");

  const own = rendered({ ...ASKED, status: "selected", selectedOptionId: "__custom__", customAnswer: "  Only\n the phone ", selectedAt: at });
  assert.equal(textOf(own.byClass("chat-card-row-outcome")[0]!), `@taylor · Only the phone ${formatChatTime(at)}`, "her own words, on one line");

  const cancelled = rendered({ ...ASKED, status: "cancelled", cancelledAt: at });
  assert.equal(textOf(cancelled.byClass("chat-card-row-outcome")[0]!), `@taylor · Cancelled ${formatChatTime(at)}`);

  const expired = rendered({ ...ASKED, status: "cancelled", cancelledAt: at, expiredAt: at });
  assert.equal(textOf(expired.byClass("chat-card-row-outcome")[0]!), `@taylor · Expired ${formatChatTime(at)}`);
});

test("a translated choice keeps the original options and descriptions when reopened", () => {
  try {
    act(() => setActiveLocale("zh-CN"));
    const options = [{ id: "o1", label: "Settings", description: "1m" }, { id: "o2", label: "设置" }];
    const used = rendered({ ...ASKED, question: "Projects", options, status: "selected", selectedOptionId: "o1" });
    act(() => used.byClass("chat-card-row")[0]!.props.onClick());
    const body = used.byClass("chat-used-card-body")[0]!;
    assert.deepEqual(body.findAllByType("strong").map(textOf), options.map((item) => item.label));
    assert.match(textOf(body), /Projects.*1m/);
  } finally {
    act(() => setActiveLocale("en"));
  }
});

test("a choice that still asks is the whole card, with its options and buttons", () => {
  const asking = rendered(ASKED);
  assert.equal(asking.byClass("chat-card-row").length, 0);
  assert.equal(textOf(asking.root.find((node) => node.props?.className === "chat-choice-question")), "Should a folded card stay folded on every device?");
  assert.equal(asking.byClass("chat-choice-option").length, 3, "two options and her own answer");
  assert.ok(asking.root.findAll((node) => node.type === "button" && textOf(node) === "Cancel").length === 1);
});

test("her own answer and a note are written in one field with the composer's round button, and Enter sends them", () => {
  const sent: unknown[] = [];
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<ChatChoiceCard choice={ASKED} requesterLabel="@taylor" submitting={false} onConfirm={(response) => { sent.push(response); }} />);
  });
  const root = renderer!.root;
  const field = () => root.find((node) => node.type === "textarea");
  const round = () => root.find((node) => node.type === "button" && node.props.className === "composer-send-button");
  const type = (value: string): void => act(() => field().props.onChange({ target: { value } }));
  const enter = (init: Record<string, unknown> = {}): void => act(() => field().props.onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => undefined, ...init }));
  type("And old cards too.");
  act(() => round().props.onClick());
  assert.deepEqual(sent.splice(0), [{ selectedOptionId: "o1", note: "And old cards too." }]);

  act(() => root.findAll((node) => node.type === "input" && node.props.type === "radio").at(-1)!.props.onChange());
  assert.equal(field().props["aria-label"], "Your answer");
  assert.equal(round().props.disabled, true, "nothing written yet");
  enter();
  assert.deepEqual(sent.splice(0), []);
  type("Only the phone");
  enter({ shiftKey: true });
  assert.deepEqual(sent.splice(0), [], "Shift+Enter is a new line");
  enter();
  assert.deepEqual(sent.splice(0), [{ selectedOptionId: "__custom__", customAnswer: "Only the phone" }]);
  act(() => root.find((node) => node.type === "button" && textOf(node) === "Cancel").props.onClick());
  assert.deepEqual(sent.splice(0), [{ cancel: true }]);
});

test("an answered card's line settles in as it is answered, and stands at once when its row comes back or the chat is opened with it", () => {
  const asked: ChatAwaitingItem[] = [{ kind: "choice", id: "choice:m1", askedAt: "", message: { id: "m1" } as ChatMessage, choice: ASKED }];
  const none: ChatAwaitingItem[] = [];
  let moves = false;
  const Line = (): null => {
    moves = useCardSettleClass(ASKED.id) !== "";
    return null;
  };
  const view = (items: ChatAwaitingItem[], line: boolean) => <ChatAnsweredCardsProvider items={items}>{line && <Line />}</ChatAnsweredCardsProvider>;
  test.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let renderer: ReturnType<typeof create> | undefined;
    act(() => { renderer = create(view(none, true)); });
    assert.equal(moves, false, "the chat opened with it");
    act(() => renderer!.update(view(asked, false)));
    act(() => renderer!.update(view(none, true)));
    assert.equal(moves, true, "answered above the composer");
    act(() => renderer!.update(view(none, false)));
    act(() => renderer!.update(view(none, true)));
    assert.equal(moves, false, "scrolled away and back at once");
    act(() => renderer!.update(view(asked, false)));
    act(() => renderer!.update(view(none, false)));
    act(() => test.mock.timers.tick(1000));
    act(() => renderer!.update(view(none, true)));
    assert.equal(moves, false, "its row came long after the answer");
  } finally {
    test.mock.timers.reset();
  }
});
