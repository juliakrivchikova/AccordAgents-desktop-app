import type { PaperViewRequest } from "../../shared/types";

type View = PaperViewRequest["view"];

/** A tab taken to another window is there again before this is over: one visit, in which no member's change goes through. */
const CLOSES_AFTER_MS = 2_000;

interface OpenPaper {
  conversationId: string;
  /** By the window that has it on screen. */
  views: Map<number, View>;
  closing?: ReturnType<typeof setTimeout>;
}

/**
 * What the User has open of a paper on this computer, in whichever window: her
 * server knows the computer, not its windows. The text being edited in one of
 * them counts before it being read in another, and it is closed once none has it.
 */
export class PaperViews {
  private readonly papers = new Map<string, OpenPaper>();

  constructor(private readonly tell: (request: PaperViewRequest) => Promise<void>, private readonly closesAfterMs = CLOSES_AFTER_MS) {}

  async say(window: number, { conversationId, artifactId, view }: PaperViewRequest): Promise<void> {
    const paper = this.papers.get(artifactId) ?? { conversationId, views: new Map<number, View>() };
    if (view === "closed" && !paper.views.delete(window)) return;
    if (view !== "closed") paper.views.set(window, view);
    this.papers.set(artifactId, paper);
    clearTimeout(paper.closing);
    if (paper.views.size > 0) return this.tell({ conversationId, artifactId, view: [...paper.views.values()].includes("editing") ? "editing" : "reading" });
    paper.closing = setTimeout(() => {
      this.papers.delete(artifactId);
      void this.tell({ conversationId, artifactId, view: "closed" });
    }, this.closesAfterMs);
    paper.closing.unref?.();
  }

  /** The window is gone, or its page is loaded anew. */
  forget(window: number): void {
    for (const [artifactId, { conversationId }] of [...this.papers]) void this.say(window, { conversationId, artifactId, view: "closed" });
  }
}
