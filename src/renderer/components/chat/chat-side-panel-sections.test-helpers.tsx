import { type ReactTestInstance } from "react-test-renderer";
import type { ArtifactSummary, ChatMessage } from "../../../shared/types";

export const noop = (): void => undefined;
export const click = { defaultPrevented: false, preventDefault: noop, stopPropagation: noop };
export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
export const byTestId = (id: string) => (node: ReactTestInstance): boolean =>
  typeof node.type === "string" && node.props["data-testid"] === id;
export const byAriaLabel = (label: string) => (node: ReactTestInstance): boolean =>
  node.type === "button" && node.props["aria-label"] === label;

(globalThis as { window?: Window }).window ??= globalThis as unknown as Window;

export const makeMessage = (id: string, createdAt: string, metadata?: ChatMessage["metadata"]): ChatMessage => ({
  id,
  role: "user",
  content: "hello",
  createdAt,
  status: "done",
  ...(metadata ? { metadata } : {})
});

export const makeArtifact = (overrides: Partial<ArtifactSummary> & { id: string; name: string }): ArtifactSummary => ({
  conversationId: "chat-1",
  lifecycle: "published",
  owner: "user",
  contributors: [],
  labels: [],
  approval: { requiredSigners: [], state: "none-required", signedCurrent: [] },
  headVersion: 1,
  draftRosterRevision: 0,
  submittedDraftCount: 0,
  requiredDraftCount: 0,
  createdAt: "2026-12-06T08:00:00.000Z",
  updatedAt: "2026-12-06T09:00:00.000Z",
  ...overrides
});
