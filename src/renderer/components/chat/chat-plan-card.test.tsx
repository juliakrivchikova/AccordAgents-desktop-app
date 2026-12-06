import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import type { TaskPlanStep } from "../../../shared/tasks";
import { ChatPlanCard } from "./chat-plan-card";

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

const LIVE_STEPS: TaskPlanStep[] = [
  { text: "Inspect live frame transport", status: "completed" },
  { text: "Preserve plan across text frames", status: "completed" },
  { text: "Build collapsible ChatPlanCard", status: "in_progress" },
  { text: "Run desktop QA verification", status: "pending" }
];

const FINISHED_STEPS: TaskPlanStep[] = [
  { text: "Inspect live frame transport", status: "completed" },
  { text: "Preserve plan across text frames", status: "completed" },
  { text: "Build collapsible ChatPlanCard", status: "completed" },
  { text: "Run desktop QA verification", status: "completed" }
];

test("live ChatPlanCard starts expanded, respects manual toggle across streaming updates, and defaults collapsed on finish", () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(<ChatPlanCard plan={LIVE_STEPS} live />);
  });
  const root = renderer!.root;
  const card = () => root.find((node) => node.props?.["data-testid"] === "chat-plan-card");
  const toggle = () => root.find((node) => node.type === "button" && node.props?.className === "chat-plan-card-toggle");

  assert.equal(card().props["data-expanded"], "true");
  assert.equal(toggle().props["aria-expanded"], true);
  assert.match(textOf(card()), /2\/4/);
  assert.match(textOf(card()), /Build collapsible ChatPlanCard/);
  const liveMarks = root.findAll((node) => node.type === "svg" && node.props?.role === "img").map((node) => node.props["aria-label"]);
  assert.deepEqual(liveMarks, ["In progress", "Pending"], "visible step status icons expose accessible labels");

  // Collapse manually while streaming.
  act(() => {
    toggle().props.onClick();
  });
  assert.equal(card().props["data-expanded"], "false");
  assert.equal(toggle().props["aria-expanded"], false);
  assert.match(textOf(toggle()), /Build collapsible ChatPlanCard/, "collapsed live header previews active step");

  // Streaming update arrives: must NOT re-open over user's collapse.
  const nextSteps: TaskPlanStep[] = [
    ...LIVE_STEPS.slice(0, 2),
    { text: "Build collapsible ChatPlanCard", status: "completed" },
    { text: "Run desktop QA verification", status: "in_progress" }
  ];
  act(() => {
    renderer!.update(<ChatPlanCard plan={nextSteps} live />);
  });
  assert.equal(card().props["data-expanded"], "false");
  assert.match(textOf(toggle()), /3\/4/);
  assert.match(textOf(toggle()), /Run desktop QA verification/);

  // User re-expands while live, then reply finishes -> cleanly collapses on finish.
  act(() => {
    toggle().props.onClick();
  });
  assert.equal(card().props["data-expanded"], "true");

  act(() => {
    renderer!.update(<ChatPlanCard plan={FINISHED_STEPS} live={false} />);
  });
  assert.equal(card().props["data-live"], "false");
  assert.equal(card().props["data-expanded"], "false");
  assert.match(textOf(toggle()), /4\/4 completed/);

  act(() => renderer!.unmount());
});

test("finished ChatPlanCard starts collapsed and expands on click to show all completed steps directly", () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(<ChatPlanCard plan={FINISHED_STEPS} />);
  });
  const root = renderer!.root;
  const card = () => root.find((node) => node.props?.["data-testid"] === "chat-plan-card");
  const toggle = () => root.find((node) => node.type === "button" && node.props?.className === "chat-plan-card-toggle");

  assert.equal(card().props["data-expanded"], "false");
  assert.equal(root.findAll((node) => node.type === "ol").length, 0);

  act(() => {
    toggle().props.onClick();
  });
  assert.equal(card().props["data-expanded"], "true");
  const items = root.findAll((node) => node.type === "li");
  assert.equal(items.length, FINISHED_STEPS.length, "all completed steps shown without a nested done fold");
  const finishedMarks = root.findAll((node) => node.type === "svg" && node.props?.role === "img").map((node) => node.props["aria-label"]);
  assert.deepEqual(finishedMarks, ["Completed", "Completed", "Completed", "Completed"], "completed step icons expose Completed label");
  assert.match(textOf(card()), /Inspect live frame transport/);
  assert.match(textOf(card()), /Run desktop QA verification/);

  act(() => {
    toggle().props.onClick();
  });
  assert.equal(card().props["data-expanded"], "false");
  act(() => renderer!.unmount());
});

test("empty plan renders nothing", () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(<ChatPlanCard plan={[]} live />);
  });
  assert.equal(renderer!.toJSON(), null);
  act(() => renderer!.unmount());
});
