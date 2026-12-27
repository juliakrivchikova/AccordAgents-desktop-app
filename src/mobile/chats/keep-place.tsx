import { Component, type ReactNode, type RefObject } from "react";

/** A list that has not moved for so long is at rest. */
const REST_MS = 120;

interface KeepPlaceProps {
  /** What scrolls: the <Body> that stands in it. */
  scroller: RefObject<HTMLElement>;
  /** What the list is of: with another one nothing is kept. */
  of: string;
  children: ReactNode;
}

/**
 * Rows that come, go and change places around the ones she reads leave those
 * where they are. Only at the very top the news come into view.
 *
 * Nothing changes while a finger or its momentum moves the list: iOS ends a
 * flick at the smallest write, and without one the rows would jump under the
 * finger. A class: only it sees the screen before a change.
 */
export class KeepPlace extends Component<KeepPlaceProps> {
  private listening?: AbortController;
  private isTouched = false;
  private moving?: ReturnType<typeof setTimeout>;

  override componentDidMount(): void {
    const { signal } = this.listening = new AbortController();
    const list = this.props.scroller.current!;
    const touch = ({ touches }: TouchEvent): void => {
      this.isTouched = touches.length > 0;
      this.catchUp();
    };
    for (const name of ["touchstart", "touchend", "touchcancel"] as const) list.addEventListener(name, touch, { passive: true, signal });
    list.addEventListener("scroll", () => {
      clearTimeout(this.moving);
      this.moving = setTimeout(() => {
        this.moving = undefined;
        this.catchUp();
      }, REST_MS);
    }, { passive: true, signal });
  }

  override componentWillUnmount(): void {
    clearTimeout(this.moving);
    this.listening?.abort();
  }

  override shouldComponentUpdate(next: KeepPlaceProps): boolean {
    return next.of !== this.props.of || !this.isMoving();
  }

  override getSnapshotBeforeUpdate(before: KeepPlaceProps): ReadonlyMap<Element, number> | null {
    const list = this.props.scroller.current!;
    if (before.of !== this.props.of || list.scrollTop <= 1) return null;
    const { top, bottom } = list.getBoundingClientRect();
    const places = [...list.querySelectorAll("button")].map((row) => [row, row.getBoundingClientRect()] as const);
    return new Map(places.filter(([, row]) => row.bottom > top && row.top < bottom).map(([row, place]) => [row, place.top]));
  }

  override componentDidUpdate(_before: KeepPlaceProps, _state: unknown, places: ReadonlyMap<Element, number> | null): void {
    const moved = [...places ?? []].filter(([row]) => row.isConnected).map(([row, top]) => row.getBoundingClientRect().top - top).sort((left, right) => left - right);
    // The one in the middle: a chat with news goes up alone, and must not take her along.
    const by = moved[moved.length >> 1] ?? 0;
    if (Math.abs(by) >= 1) this.props.scroller.current!.scrollTop += by;
  }

  override render(): ReactNode {
    return this.props.children;
  }

  private isMoving(): boolean {
    return this.isTouched || this.moving !== undefined;
  }

  private catchUp(): void {
    if (!this.isMoving()) this.forceUpdate();
  }
}
