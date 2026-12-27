import { HubRequestError } from "./httpAnswers";

/** Calls in the last minute per key (an address, a machine), and all of them
 *  together when a cap for all is given; one over either is refused (429). */
export class MinuteLimit {
  private readonly calls = new Map<string, number[]>();

  constructor(private readonly perKey: number, private readonly message: string, private readonly all = Infinity) {}

  hit(key: string, now: number): void {
    const recent = (this.calls.get(key) ?? []).filter((at) => now - at < 60_000);
    const all = this.all === Infinity ? 0 : [...this.calls.values()].reduce((count, list) => count + list.filter((at) => now - at < 60_000).length, 0);
    if (recent.length >= this.perKey || all >= this.all) throw new HubRequestError(429, this.message);
    recent.push(now);
    this.calls.set(key, recent);
    if (this.calls.size > 1_000) {
      for (const [other, list] of this.calls) if (!list.some((at) => now - at < 60_000)) this.calls.delete(other);
    }
  }
}
