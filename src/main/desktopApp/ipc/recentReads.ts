/** Shares an in-flight read and its recent success. Invalidating while a read
 * is in flight prevents its result from repopulating the cache. */
export class RecentReads<T> {
  private entries = new Map<string, { value: Promise<T>; expires: number }>();
  constructor(private readonly ttl: number, private readonly limit: number) {}
  read(key: string, fetch: () => Promise<T>, cacheable: (value: T) => boolean = () => true): Promise<T> {
    const existing = this.entries.get(key);
    if (existing && existing.expires > Date.now()) return existing.value;
    const value = fetch();
    const entry = { value, expires: Infinity };
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    const forget = () => { if (this.entries.get(key) === entry) this.entries.delete(key); };
    void value.then(result => { if (cacheable(result)) entry.expires = Date.now() + this.ttl; else forget(); }, forget);
    return value;
  }
  clear(): void { this.entries.clear(); }
}
