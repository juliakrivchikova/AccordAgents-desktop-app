import { PAPER_VIEW_LASTS_MS } from "../shared/paperView";
import type { PaperViewRequest } from "../shared/types";

type View = Exclude<PaperViewRequest["view"], "closed">;
/** What a device said last of a paper; `closed` too, for what it said before that may still come. */
interface Said extends Pick<PaperViewRequest, "view" | "at"> { timer: ReturnType<typeof setTimeout> }

/**
 * What the User has of papers on her screens now, as her devices say it again
 * and again (PaperViewRequest). Kept in memory: a server that starts again
 * hears it within seconds, and a device that went silent has nothing open.
 */
export class PaperViews {
  /** By the paper, then by the device. */
  private readonly papers = new Map<string, Map<string, Said>>();

  /** `onEdited`: she is not editing a paper on any device any more. */
  constructor(private readonly onEdited: (artifactId: string) => void, private readonly lastsMs: number = PAPER_VIEW_LASTS_MS) {}

  /** The one that holds members back most, over all her devices. */
  of(artifactId: string): View | undefined {
    const views = [...this.papers.get(artifactId)?.values() ?? []].map(({ view }) => view);
    return (["editing", "reading"] as const).find((view) => views.includes(view));
  }

  tell(deviceId: string, artifactId: string, view: PaperViewRequest["view"], at?: number): void {
    const last = this.papers.get(artifactId)?.get(deviceId);
    // Overtaken on its way by what the device said after it.
    if (at !== undefined && last?.at !== undefined && at < last.at) return;
    const timer = setTimeout(() => this.change(artifactId, (devices) => devices.delete(deviceId)), this.lastsMs);
    timer.unref?.();
    clearTimeout(last?.timer);
    this.change(artifactId, (devices) => devices.set(deviceId, { view, at: at ?? last?.at, timer }));
  }

  private change(artifactId: string, make: (devices: Map<string, Said>) => void): void {
    const before = this.of(artifactId);
    const devices = this.papers.get(artifactId) ?? new Map<string, Said>();
    make(devices);
    if (devices.size > 0) this.papers.set(artifactId, devices);
    else this.papers.delete(artifactId);
    if (before === "editing" && this.of(artifactId) !== "editing") this.onEdited(artifactId);
  }
}
