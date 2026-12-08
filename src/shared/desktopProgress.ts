import type { AgentRunProgress, ChatAgentActivityEvent, ReviewProgress } from "./types";
import type { DesktopProgress, DesktopProgressPacket, ProgressFrame } from "./types/desktopProgress";

export function progressKey(event: ReviewProgress): string | undefined {
  const id = event.agentProgress?.messageId;
  return id ? JSON.stringify([event.runId, id]) : undefined;
}

function sameStep(a: ChatAgentActivityEvent | undefined, b: ChatAgentActivityEvent): boolean {
  return a === b || (a !== undefined && a.id === b.id && a.sequence === b.sequence && a.itemId === b.itemId &&
    a.kind === b.kind && a.label === b.label && a.detail === b.detail && a.createdAt === b.createdAt &&
    a.status === b.status && a.afterContentLength === b.afterContentLength);
}

export function progressFrame(previous: AgentRunProgress | undefined, event: ReviewProgress): ProgressFrame {
  const { partialContent, activityEvents, ...header } = event.agentProgress!;
  const frame: ProgressFrame = { event: { ...event, agentProgress: header } };
  const old = previous?.partialContent;
  if (partialContent !== old) {
    frame.text = old !== undefined && partialContent?.startsWith(old)
      ? { offset: old.length, append: partialContent.slice(old.length) } : { replace: partialContent ?? null };
  }
  if (activityEvents !== previous?.activityEvents) {
    const before = new Map(previous?.activityEvents?.map(step => [step.id, step]));
    const after = activityEvents ?? [];
    const ids = new Set(after.map(step => step.id));
    const set = after.filter(step => !sameStep(before.get(step.id), step));
    const remove = [...before.keys()].filter(id => !ids.has(id));
    const implied = [...before.keys()].filter(id => ids.has(id)).concat(set.filter(step => !before.has(step.id)).map(step => step.id));
    const order = after.some((step, index) => step.id !== implied[index]) ? after.map(step => step.id) : undefined;
    if (set.length || remove.length || order || Boolean(activityEvents) !== Boolean(previous?.activityEvents)) {
      frame.steps = { set, remove, ...(order ? { order } : {}), ...(!activityEvents ? { absent: true } : {}) };
    }
  }
  return frame;
}

function replay(previous: AgentRunProgress | undefined, frame: ProgressFrame): ReviewProgress | undefined {
  let partialContent = previous?.partialContent;
  if (frame.text) {
    if ("offset" in frame.text) {
      if (partialContent?.length !== frame.text.offset) return undefined;
      partialContent += frame.text.append;
    } else partialContent = frame.text.replace ?? undefined;
  }
  let activityEvents = previous?.activityEvents;
  if (frame.steps) {
    const byId = new Map(activityEvents?.map(step => [step.id, step]));
    for (const id of frame.steps.remove) byId.delete(id);
    for (const step of frame.steps.set) byId.set(step.id, step);
    activityEvents = frame.steps.absent ? undefined : frame.steps.order?.map(id => byId.get(id)!) ?? [...byId.values()];
  }
  return { ...frame.event, agentProgress: { ...frame.event.agentProgress!,
    ...(partialContent !== undefined ? { partialContent } : {}), ...(activityEvents ? { activityEvents } : {}) } };
}

/** A repair races later packets, retries and terminal events. Only its current stream may install it. */
export class DesktopProgressReader {
  private states = new Map<string, { event: ReviewProgress; revision: number }>();
  private repairs = new Map<string, { needed: number }>();
  constructor(private readonly deliver: (event: ReviewProgress) => void,
    private readonly reset: (key: string) => Promise<DesktopProgressPacket | undefined>) {}

  receive(input: DesktopProgress): void {
    if (!("frames" in input)) {
      if (["done", "cancelled", "error"].includes(input.phase)) {
        for (const [key, state] of this.states) if (state.event.runId === input.runId) this.states.delete(key);
        for (const key of this.repairs.keys()) if (JSON.parse(key)[0] === input.runId) this.repairs.delete(key);
      }
      this.deliver(input);
      return;
    }
    const { key, revision, previous } = input;
    const state = this.states.get(key);
    if (state && revision <= state.revision) return;
    if (previous !== null && previous !== state?.revision) { this.repair(key, revision); return; }
    let prior = previous === null ? undefined : state?.event.agentProgress;
    const events: ReviewProgress[] = [];
    for (const frame of input.frames) {
      const event = replay(prior, frame);
      if (!event) { this.repair(key, revision); return; }
      prior = event.agentProgress;
      events.push(event);
    }
    this.repairs.delete(key);
    this.states.delete(key);
    const last = events.at(-1);
    if (last && last.agentProgress?.state !== "finished") this.states.set(key, { event: last, revision });
    if (this.states.size > 256) this.states.delete(this.states.keys().next().value!);
    for (const event of events) this.deliver(event);
  }

  private repair(key: string, revision: number): void {
    const existing = this.repairs.get(key);
    if (existing) { existing.needed = Math.max(existing.needed, revision); return; }
    const request = { needed: revision };
    this.repairs.set(key, request);
    void (async () => {
      while (this.repairs.get(key) === request) {
        const packet = await this.reset(key);
        if (this.repairs.get(key) !== request || !packet) break;
        if (packet.revision >= request.needed) { this.receive(packet); break; }
      }
    })().catch(console.error).finally(() => { if (this.repairs.get(key) === request) this.repairs.delete(key); });
  }

  dispose(): void { this.states.clear(); this.repairs.clear(); }
}
