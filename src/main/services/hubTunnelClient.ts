import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { signHubRequest, type HubSigningIdentity } from "./hubAuth";
import { HUB_ROOM_ONLY_IF_FREE_PARAM, HUB_ROOM_REPLACED_CLOSE_CODE, HUB_ROOM_SEAT_TAKEN_STATUS, hubWebSocketUrl } from "../../shared/hubProtocol";

export type TunnelRole = "desktop" | "phone" | "machine";

export interface TunnelPeer {
  deviceId: string;
  role: string;
}

export type TunnelPeerEvent =
  | { type: "ready"; deviceId: string; peerConnected: boolean; peers: TunnelPeer[] }
  | { type: "peer-connected"; peer: TunnelPeer }
  | { type: "peer-disconnected"; peer: TunnelPeer }
  | { type: "peer-not-connected"; to?: string };

export type TunnelState =
  | "idle"
  | "connecting"
  | "connected"
  | "tunnel-reconnecting"
  | "closed";

export interface TunnelMessage {
  logicalMessageId: string;
  ciphertext: string;
}

export interface TunnelEvents {
  message: [TunnelMessage];
  state: [TunnelState];
  peer: [TunnelPeerEvent];
  error: [Error];
}

/** What the machine link and the machine host use of a room on the User's
 *  server (a stand-in in tests). */
export interface TunnelClient {
  on<EventName extends keyof TunnelEvents>(event: EventName, listener: (...args: TunnelEvents[EventName]) => void): () => void;
  currentState(): TunnelState;
  connect(): Promise<void>;
  close(): void;
  sendCiphertext(request: { logicalMessageId: string; ciphertext: string; cursor?: string; to?: string }): Promise<unknown>;
  deviceId(): string;
  /** Bytes sent but still waiting in the socket (a project copy keeps it
   *  low, so what is sent next is not queued behind its pieces). */
  bufferedBytes?(): number;
}

type Events = TunnelEvents;

interface MinimalWebSocket {
  readyState: number;
  bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
  on(event: "open" | "pong", listener: () => void): this;
  on(event: "message", listener: (data: unknown) => void): this;
  on(event: "close", listener: (code: number) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
}
const OPEN = 1;
const WebSocketClient = require("ws") as new (url: string, options?: { handshakeTimeout?: number }) => MinimalWebSocket;
/** A room link pings this often and is given up when a ping goes unanswered:
 *  a machine that slept or lost its network must not look connected. */
const ROOM_PING_MS = 25_000;
/** A join the server never answers (a connection the network dropped
 *  without telling this side) is given up after this long and tried again:
 *  until it opens, no ping watches it. */
export const ROOM_HANDSHAKE_TIMEOUT_MS = 30_000;
/** A desktop whose seat another connection of the same device took (a
 *  second copy of this desktop that ran for a while) asks for it back this
 *  often, and gets it once the other is gone: a desktop out of its
 *  machine's room sees that machine as down until it is back (2026-12-03).
 *  While the other is there, the seat stays the other's. */
export const DESKTOP_REPLACED_RETRY_MS = 60_000;

/**
 * A room on the User's own server: a device joins it with its signature,
 * sees who else is there, and passes messages that the server forwards
 * without keeping.
 */
export class HubTunnelClient implements TunnelClient {
  private readonly emitter = new EventEmitter();
  private socket?: MinimalWebSocket;
  private heartbeat?: ReturnType<typeof setInterval>;
  private state: TunnelState = "idle";
  private closed = false;
  private attempt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private ownId = "";
  /** Replaced by a newer connection of this device: joins only a free seat
   *  until it sits in the room again. */
  private onlyIfFree = false;

  constructor(private readonly options: {
    hubUrl: string;
    rendezvousId: string;
    role: TunnelRole;
    identity: () => Promise<HubSigningIdentity>;
    /** The server at the address proves it is the User's before a signed
     *  room request goes to it (HubClient's check). */
    verify?: () => Promise<void>;
    reconnectDelayMs?: number;
    /** What a connection does when a newer one of the same device takes its
     *  seat. A machine runtime stops (undefined): the newer one is the
     *  runtime that replaced it. A desktop tries again after this long
     *  (DESKTOP_REPLACED_RETRY_MS by default). */
    replacedRetryMs?: number;
    handshakeTimeoutMs?: number;
    log?: (event: string, payload: Record<string, unknown>) => void;
  }) {}

  on<Name extends keyof Events>(event: Name, listener: (...args: Events[Name]) => void): () => void {
    this.emitter.on(event, listener as (...args: unknown[]) => void);
    return () => this.emitter.off(event, listener as (...args: unknown[]) => void);
  }

  currentState(): TunnelState {
    return this.state;
  }

  deviceId(): string {
    return this.ownId;
  }

  async connect(): Promise<void> {
    this.closed = false;
    try {
      await this.open();
    } catch (error) {
      // Its identity could not be read, say: tried again like a drop.
      this.scheduleReconnect();
      throw error;
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.socket?.close(1000, "closed");
    this.socket = undefined;
    this.setState("closed");
  }

  bufferedBytes(): number {
    return this.socket?.bufferedAmount ?? 0;
  }

  async sendCiphertext(request: { logicalMessageId: string; ciphertext: string; cursor?: string; to?: string }): Promise<[]> {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) throw new Error("The hub room is not connected.");
    if (this.options.role === "machine" && !request.to?.trim()) throw new Error("A machine must target a device id on every message.");
    socket.send(JSON.stringify({ type: "send", id: request.logicalMessageId || randomUUID(), data: request.ciphertext, ...(request.to ? { to: request.to } : {}) }));
    return [];
  }

  private async open(): Promise<void> {
    if (this.closed) return;
    this.setState(this.attempt === 0 ? "connecting" : "tunnel-reconnecting");
    // Not proven (or not reached): nothing signed goes out; tried again later.
    try {
      await this.options.verify?.();
    } catch {
      this.scheduleReconnect();
      return;
    }
    const identity = await this.options.identity();
    // Closed meanwhile: a socket opened now would keep its seat for good.
    if (this.closed) return;
    this.ownId = identity.originId;
    const pathWithQuery = `/v1/room?rid=${encodeURIComponent(this.options.rendezvousId)}&role=${this.options.role}`;
    const auth = signHubRequest(identity, { method: "GET", pathWithQuery });
    // Outside what is signed: it only makes the join more modest.
    const onlyIfFree = this.onlyIfFree ? `&${HUB_ROOM_ONLY_IF_FREE_PARAM}=1` : "";
    const url = hubWebSocketUrl(this.options.hubUrl, `${pathWithQuery}${onlyIfFree}&auth=${encodeURIComponent(auth)}`);
    const socket = new WebSocketClient(url, { handshakeTimeout: this.options.handshakeTimeoutMs ?? ROOM_HANDSHAKE_TIMEOUT_MS });
    this.socket = socket;
    let answered = true;
    let seatTaken = false;
    socket.on("pong", () => { answered = true; });
    socket.on("open", () => {
      this.attempt = 0;
      this.setState("connected");
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => {
        if (this.socket !== socket) return;
        if (!answered) {
          socket.terminate();
          return;
        }
        answered = false;
        try { socket.ping(); } catch { socket.terminate(); }
      }, ROOM_PING_MS);
      this.heartbeat.unref?.();
    });
    socket.on("message", (data) => this.handle(data));
    socket.on("error", (error) => {
      if (error.message === `Unexpected server response: ${HUB_ROOM_SEAT_TAKEN_STATUS}`) seatTaken = true;
      if (this.emitter.listenerCount("error") > 0) this.emitter.emit("error", error);
    });
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = undefined;
      if (this.closed) return;
      const retryMs = this.replacedRetryMs();
      if (seatTaken && retryMs !== undefined) {
        // The newer connection of this device is still there.
        this.options.log?.("hub-room.seat-taken", { rendezvousId: this.options.rendezvousId, role: this.options.role, retryMs });
        this.scheduleReconnect(retryMs);
        return;
      }
      if (code === HUB_ROOM_REPLACED_CLOSE_CODE) {
        // Replaced by a newer connection of this device. A machine runtime
        // stops: the newer one is the runtime that replaced it. A desktop
        // comes back later, or it would stay out of its machine's room for
        // good once the other copy is gone. It asks only for a free seat, so
        // the newer one keeps it while it runs.
        this.options.log?.("hub-room.replaced", { rendezvousId: this.options.rendezvousId, role: this.options.role, ...(retryMs === undefined ? {} : { retryMs }) });
        if (retryMs === undefined) {
          this.setState("closed");
          return;
        }
        this.onlyIfFree = true;
        this.scheduleReconnect(retryMs);
        return;
      }
      this.scheduleReconnect();
    });
  }

  private replacedRetryMs(): number | undefined {
    if (this.options.replacedRetryMs !== undefined) return this.options.replacedRetryMs;
    return this.options.role === "desktop" ? DESKTOP_REPLACED_RETRY_MS : undefined;
  }

  private scheduleReconnect(atLeastMs = 0): void {
    if (this.closed || this.timer) return;
    const base = this.options.reconnectDelayMs ?? 1_000;
    const delay = Math.max(atLeastMs, Math.min(base * 60, base * 2 ** this.attempt)) * (0.75 + Math.random() / 2);
    this.attempt = Math.min(this.attempt + 1, 8);
    this.setState("tunnel-reconnecting");
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.open().catch(() => this.scheduleReconnect());
    }, delay);
    this.timer.unref?.();
  }

  private handle(data: unknown): void {
    let frame: { type?: string; deviceId?: string; peers?: TunnelPeer[]; peer?: TunnelPeer; from?: string; id?: string; data?: string; code?: string; to?: string };
    try {
      frame = JSON.parse(String(data)) as typeof frame;
    } catch {
      return;
    }
    if (frame.type === "ready") {
      // Seated: a later replacement starts the modest asking again.
      this.onlyIfFree = false;
      const peers = Array.isArray(frame.peers) ? frame.peers.filter((peer) => typeof peer?.deviceId === "string" && typeof peer?.role === "string") : [];
      this.emitter.emit("peer", { type: "ready", deviceId: frame.deviceId ?? this.ownId, peerConnected: peers.length > 0, peers } satisfies TunnelPeerEvent);
    } else if (frame.type === "peer-connected" && frame.peer) {
      this.emitter.emit("peer", { type: "peer-connected", peer: frame.peer } satisfies TunnelPeerEvent);
    } else if (frame.type === "peer-disconnected" && frame.peer) {
      this.emitter.emit("peer", { type: "peer-disconnected", peer: frame.peer } satisfies TunnelPeerEvent);
    } else if (frame.type === "error" && frame.code === "peer-not-connected") {
      this.emitter.emit("peer", { type: "peer-not-connected", ...(frame.to ? { to: frame.to } : {}) } satisfies TunnelPeerEvent);
    } else if (frame.type === "message" && typeof frame.data === "string") {
      this.emitter.emit("message", { logicalMessageId: frame.id ?? "", ciphertext: frame.data } satisfies TunnelMessage);
    }
  }

  private setState(next: TunnelState): void {
    if (this.state === next) return;
    this.state = next;
    this.emitter.emit("state", next);
  }
}
