import { createHash } from "node:crypto";
import { OpenAiTranslation } from "./openAiTranslation";

const CACHE_SIZE = 64;

/** Messages put into English for picking notes, remembered by their text:
 *  members asked with the same message translate it once. Never stops
 *  search by meaning: a translation that failed or came late is none. */
export class MessageTranslations {
  private readonly cache = new Map<string, string>();

  constructor(private readonly fetchImpl?: typeof fetch, private readonly baseUrl?: string) {}

  async english(key: string, text: string, timeoutMs: number, cancel?: AbortSignal, cachedOnly = false): Promise<string | undefined> {
    const input = text.trim();
    if (!input) return undefined;
    const cacheKey = createHash("sha256").update(`${createHash("sha256").update(key).digest("hex")}\n${input}`).digest("hex");
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined || cachedOnly) return cached;
    const english = await new OpenAiTranslation(key, this.fetchImpl, this.baseUrl).toEnglish(input, timeoutMs, cancel);
    if (english === undefined) return undefined;
    this.cache.set(cacheKey, english);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    return english;
  }
}
