import { createHash } from "node:crypto";
import { OpenAiTranslation } from "./openAiTranslation";

const CACHE_SIZE = 64;

/** Messages put into English for picking notes, remembered by their text:
 *  members asked with the same message translate it once. Never stops
 *  search by meaning: a translation that failed or came late is none. */
export class MessageTranslations {
  private readonly cache = new Map<string, string>();
  /** Asked now: members asked with one message at once wait for one request. */
  private readonly asking = new Map<string, Promise<string | undefined>>();

  constructor(private readonly fetchImpl?: typeof fetch, private readonly baseUrl?: string) {}

  async english(key: string, text: string, timeoutMs: number, cancel?: AbortSignal, cachedOnly = false): Promise<string | undefined> {
    const input = text.trim();
    if (!input) return undefined;
    const cacheKey = createHash("sha256").update(`${createHash("sha256").update(key).digest("hex")}\n${input}`).digest("hex");
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined || cachedOnly) return cached;
    const asked = this.asking.get(cacheKey);
    if (asked) return asked;
    const asking = new OpenAiTranslation(key, this.fetchImpl, this.baseUrl).toEnglish(input, timeoutMs, cancel).then((english) => {
      if (english !== undefined) {
        this.cache.set(cacheKey, english);
        if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
      }
      return english;
    }).finally(() => this.asking.delete(cacheKey));
    this.asking.set(cacheKey, asking);
    return asking;
  }
}
