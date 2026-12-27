import type { PageViewAsk, PageViewNews } from "../../../shared/pageView";
import type { ViewRoom, ViewRoomOptions } from "../viewRoom";

/** The computer comes back within this, or the room is left until it asks again. */
const EMPTY_LEAVE_MS = 60_000;

export interface ViewerSeatDependencies {
  open(handlers: Pick<ViewRoomOptions, "onMessage" | "onPeer">): Promise<ViewRoom>;
  take(ask: PageViewAsk, bytes: Uint8Array): void;
  left(): void;
}

/** This machine's place in the room of the live picture: taken as the
 *  User's computer asks for one, given up after it left. */
export class ViewerSeat {
  private room?: Promise<ViewRoom>;
  private live?: ViewRoom;
  private empty?: NodeJS.Timeout;

  constructor(private readonly deps: ViewerSeatDependencies) {}

  async join(): Promise<void> {
    if (!this.room) {
      const room = this.room = this.deps.open({
        onMessage: (body, bytes) => this.deps.take(body as PageViewAsk, bytes),
        onPeer: (there) => {
          clearTimeout(this.empty);
          if (there) return;
          this.deps.left();
          this.leaveLater();
        }
      });
      this.leaveLater();
      room.then((live) => { if (this.room === room) this.live = live; else live.close(); }, () => { if (this.room === room) this.room = undefined; });
    }
    await this.room;
  }

  send(news: PageViewNews, bytes?: Uint8Array): void {
    this.live?.send(news, bytes);
  }

  leave(): void {
    clearTimeout(this.empty);
    this.room = undefined;
    this.live?.close();
    this.live = undefined;
  }

  private leaveLater(): void {
    clearTimeout(this.empty);
    this.empty = setTimeout(() => this.leave(), EMPTY_LEAVE_MS);
    this.empty.unref();
  }
}
