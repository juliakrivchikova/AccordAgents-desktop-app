import { OPENAI_BASE_URL } from "./openAiEmbeddings";

/** The small chat model that puts a message into English before notes are
 *  picked for it by meaning: members write their notes in English, and the
 *  prints of two languages match poorly (on the User's messages the right
 *  note was picked for 26% of them as written, 47-49% translated, 2026-12-06). */
export const TRANSLATION_MODEL = "gpt-5.4-nano";
/** At most this many characters of a message are translated: the answer's
 *  time grows with its length, and a message's start says what it is about. */
export const TRANSLATION_MAX_CHARS = 1500;

const INSTRUCTION = "Translate the text into English. If it is already in English, repeat it unchanged. " +
  "Keep names, code, file paths and product terms as they are. Output only the translation.";

/** A message in English, with the User's key; never throws: undefined when
 *  OpenAI did not answer in time or refused (the message is then searched as
 *  written, and search by meaning goes on). The key never leaves this object
 *  but in the request's Authorization header. */
export class OpenAiTranslation {
  constructor(
    private readonly key: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl: string = OPENAI_BASE_URL
  ) {}

  async toEnglish(text: string, timeoutMs: number, cancel?: AbortSignal): Promise<string | undefined> {
    const input = text.slice(0, TRANSLATION_MAX_CHARS).trim();
    if (!input) return undefined;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    const onCancel = () => abort.abort();
    cancel?.addEventListener("abort", onCancel, { once: true });
    if (cancel?.aborted) abort.abort();
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.key}` },
        body: JSON.stringify({
          model: TRANSLATION_MODEL,
          reasoning_effort: "none",
          messages: [{ role: "system", content: INSTRUCTION }, { role: "user", content: input }]
        }),
        signal: abort.signal
      });
      // Raced with the limit, not left to the connection to give up.
      const body = await Promise.race([
        response.json().catch(() => undefined) as Promise<{ choices?: Array<{ message?: { content?: unknown } }> } | undefined>,
        new Promise<undefined>((resolve) => {
          if (abort.signal.aborted) resolve(undefined);
          abort.signal.addEventListener("abort", () => resolve(undefined), { once: true });
        })
      ]);
      if (!response.ok || abort.signal.aborted) return undefined;
      const content = body?.choices?.[0]?.message?.content;
      return typeof content === "string" && content.trim() ? content.trim() : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
      cancel?.removeEventListener("abort", onCancel);
    }
  }
}
