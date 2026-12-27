/**
 * A chat whose main composer should take the keyboard once it is shown: a
 * chat just made by Fork to new chat opens with its composer focused and
 * empty (the first message there makes the fork), or holding the message
 * Fork from here was chosen under, the caret after it; Add to chat in the project
 * files puts the caret right after the mention it inserted. Asked when the
 * chat is opened, taken once by that chat's main composer: at once when it
 * is already on screen, otherwise when it appears. Opening another chat (or
 * none) drops it, so it never takes the keyboard on a later visit.
 */
export interface ComposerFocusRequest {
  /** Where the caret goes; where it was when not given. */
  caret?: number;
}

const pending = new Map<string, ComposerFocusRequest>();
const listeners = new Set<() => void>();
/** Each chat's main composer on screen: where its caret is, once it has had one. */
const carets = new Map<string, () => number | undefined>();

export function requestComposerFocus(conversationId: string, caret?: number): void {
  pending.set(conversationId, caret === undefined ? {} : { caret });
  for (const listener of [...listeners]) listener();
}

/** This chat's request for its composer, if there is one; taken once. */
export function takeComposerFocusRequest(conversationId: string | undefined): ComposerFocusRequest | undefined {
  if (conversationId === undefined) return undefined;
  const request = pending.get(conversationId);
  pending.delete(conversationId);
  return request;
}

/** Another chat (or none) is being opened: a request for any other chat is void. */
export function dropComposerFocusRequestsExcept(conversationId: string | undefined): void {
  for (const id of [...pending.keys()]) {
    if (id !== conversationId) pending.delete(id);
  }
}

/** Called on every new request, for a composer already on screen. */
export function onComposerFocusRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The chat's main composer on screen tells where its caret is (undefined until the User has been in it). */
export function provideComposerCaret(conversationId: string, read: () => number | undefined): () => void {
  carets.set(conversationId, read);
  return () => {
    if (carets.get(conversationId) === read) carets.delete(conversationId);
  };
}

/** Where the caret is in this chat's main composer; undefined when it is not on screen or was never focused. */
export function composerCaret(conversationId: string): number | undefined {
  return carets.get(conversationId)?.();
}
