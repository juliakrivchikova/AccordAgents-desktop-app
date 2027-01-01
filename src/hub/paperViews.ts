import { PAPER_VIEW_LASTS_MS } from "../shared/hubOps";
import type { PaperViewRequest } from "../shared/types";

type View = Exclude<PaperViewRequest["view"], "closed">;
interface Open { view: View; timer: ReturnType<typeof setTimeout> }

/**
 * What the User has of papers on her screens now, as her devices say it again
 * and again (PaperViewRequest). Kept in memory: a server that starts again
 * hears it within seconds, and a device that went silent has nothing open.
 */
export class PaperViews {
  /** By the paper, then by the device. */
  private readonly papers = new Map<string, Map<string, Open>>();

  /** `onEdited`: she is not editing a paper on any device any more. */
  constructor(private readonly onEdited: (artifactId: string) => void, private readonly lastsMs: number = PAPER_VIEW_LASTS_MS) {}

  /** The one that holds members back most, over all her devices. */
  of(artifactId: string): View | undefined {
    const views = [...this.papers.get(artifactId)?.values() ?? []].map(({ view }) => view);
    return views.includes("editing") ? "editing" : views[0];
  }

  tell(deviceId: string, artifactId: string, view: PaperViewRequest["view"]): void {
    const before = this.of(artifactId);
    const devices = this.papers.get(artifactId) ?? new Map<string, Open>();
    clearTimeout(devices.get(deviceId)?.timer);
    devices.delete(deviceId);
    if (view !== "closed") {
      const timer = setTimeout(() => this.tell(deviceId, artifactId, "closed"), this.lastsMs);
      timer.unref?.();
      devices.set(deviceId, { view, timer });
    }
    if (devices.size > 0) this.papers.set(artifactId, devices);
    else this.papers.delete(artifactId);
    if (before === "editing" && this.of(artifactId) !== "editing") this.onEdited(artifactId);
  }
}
