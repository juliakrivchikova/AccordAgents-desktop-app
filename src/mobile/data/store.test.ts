import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { createStore, derive, useStore } from "./store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("a derived value calls back only when it changed, and each subscription ends alone", () => {
  const source = createStore(1);
  const isEven = derive([source], () => source.get() % 2 === 0);
  const other = derive([source], () => source.get());
  let calls = 0;
  const listener = (): void => void (calls += 1);
  isEven.subscribe(listener);
  other.subscribe(listener)();
  source.set(3);
  source.set(4);
  assert.equal(calls, 1);
});

test("a component may read anything new made of a store, a set too", () => {
  const ids = createStore<readonly string[]>(["a"]);
  let draws = 0;
  const Count = () => {
    draws += 1;
    return createElement("b", null, useStore(ids, (value) => new Set(value)).size);
  };
  let drawn: ReturnType<typeof create> | undefined;
  act(() => {
    drawn = create(createElement(Count));
  });
  act(() => ids.set(["a", "b"]));
  assert.deepEqual([drawn?.root.findByType("b").children, draws], [["2"], 2]);
  act(() => drawn?.unmount());
});
