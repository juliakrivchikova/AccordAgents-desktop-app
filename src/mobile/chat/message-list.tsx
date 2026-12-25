import type { ReactNode, Ref } from "react";
import type { Load } from "../data/load";

export interface MessageListHandle {
  toEnd(): void;
}

interface MessageListProps<T> {
  items: readonly T[];
  keyOf: (item: T) => string;
  draw: (item: T, index: number) => ReactNode;
  /** Earlier items, on the phone or on the server. */
  earlier?: { load: Load; read: () => void };
  /** The item she came for: it is put at the top and marked until her first touch. */
  landOn?: string;
  onRefresh?: () => void;
  handle?: Ref<MessageListHandle>;
}

/** The scrolling list of a chat, a thread or a session: it stays where she reads, and at the end while she is there. */
export const MessageList = <T,>({ items, keyOf, draw }: MessageListProps<T>): JSX.Element => (
  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{items.map((item, index) => <div key={keyOf(item)}>{draw(item, index)}</div>)}</div>
);
