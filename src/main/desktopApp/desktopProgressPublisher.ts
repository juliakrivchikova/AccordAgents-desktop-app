import type { ReviewProgress } from "../../shared/types";
import { progressFrame, progressKey } from "../../shared/desktopProgress";
import type { DesktopProgress, DesktopProgressPacket } from "../../shared/types/desktopProgress";

export class DesktopProgressPublisher {
  private sequence = 0;
  private readonly states = new Map<string, { event: ReviewProgress; revision: number }>();
  private batch?: DesktopProgressPacket;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly send: (packet: DesktopProgress) => void) {}

  publish(event: ReviewProgress): void {
    const key = progressKey(event);
    if (this.batch && (this.batch.key !== key || event.agentProgress?.state === "finished")) this.flush();
    if (!key) {
      if (["done", "cancelled", "error"].includes(event.phase)) {
        for (const [id, state] of this.states) if (state.event.runId === event.runId) this.states.delete(id);
      }
      this.send(event);
      return;
    }
    const state = event.agentProgress?.state === "finished" ? undefined : this.states.get(key);
    const frame = progressFrame(state?.event.agentProgress, event);
    const packet = this.batch ??= { key, previous: state?.revision ?? null, revision: ++this.sequence, frames: [] };
    packet.frames.push(frame);
    this.states.delete(key);
    this.states.set(key, { event, revision: packet.revision });
    if (this.states.size > 256) this.states.delete(this.states.keys().next().value!);
    if (event.agentProgress?.state === "finished" || frame.text || !state || packet.frames.length >= 128) {
      this.flush();
      if (event.agentProgress?.state === "finished") this.states.delete(key);
    } else if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), 16);
      this.timer.unref();
    }
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const packet = this.batch;
    this.batch = undefined;
    if (packet) this.send(packet);
  }

  reset(key: string): DesktopProgressPacket | undefined {
    if (this.batch?.key === key) this.flush();
    const state = this.states.get(key);
    return state && { key, previous: null, revision: state.revision, frames: [progressFrame(undefined, state.event)] };
  }
}
