import type { zhCNDictionary } from "./zhCN";

/**
 * What the app may translate: only its own words. A word or a sentence of the
 * dictionaries, or a sentence the app put together (`appSentence`). Text that
 * came from elsewhere (a CLI's output, a step's description, a command, a
 * path, a title or a name somebody gave) is a plain `string`: `t()` does not
 * take it, so it is shown exactly as it came.
 */
export type AppText = keyof typeof zhCNDictionary | AppSentence | "";

declare const APP_SENTENCE: unique symbol;

/** A sentence the app built from its own words and values ("Waiting for
 *  @coder"). It is translated by its template in sentences.ts ("Waiting for
 *  {who}"), which takes the values out and keeps them as they are. */
export type AppSentence = string & { readonly [APP_SENTENCE]: true };

/** Marks a sentence as the app's own. Never call it on text that came from
 *  elsewhere: such text may stand only as a value inside the sentence. */
export function appSentence(text: string): AppSentence {
  return text as AppSentence;
}
