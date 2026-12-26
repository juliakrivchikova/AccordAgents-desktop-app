import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { deriveMachineChannelKey } from "../../shared/machineChannelKey";
import type { MobilePairingPackage } from "../../shared/mobilePairing";
import { pageViewRoom } from "../../shared/pageView";
import type { DeviceIdentityRecord } from "./storage";
import type { TunnelClient } from "./hubTunnelClient";

const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const LENGTH_BYTES = 4;
/** More goes in several messages, so that a slow line has something to hear
 *  while a large one is on its way; the server takes 4 MB in one, as base64. */
const PART_BYTES = 128 * 1024;
/** The server lets go of a device it has 8 MB waiting for, as base64: more than this is not sent. */
const MESSAGE_BYTES_MAX = 5_400_000;
/** Each side says this often that it is there. */
const BEAT_MS = 2_000;
/** Nothing heard for this long: gone, though no connection was closed (a
 *  network that went away, a machine that hangs). */
const SILENT_MS = 6_000;

interface Head {
  /** The sender's connection. */
  from: string;
  /** The connection it is meant for; none: a greeting. */
  to?: string;
  /** Grows with each message of a connection. */
  n: number;
  /** The rest of it comes next. */
  more?: true;
}

/** A text and what goes with it, told apart again by the text's length. */
function join(text: string, bytes: Uint8Array): Buffer {
  const head = Buffer.from(text);
  const length = Buffer.alloc(LENGTH_BYTES);
  length.writeUInt32BE(head.length);
  return Buffer.concat([length, head, bytes]);
}

function split(joined: Buffer): { value: unknown; bytes: Buffer } {
  const end = LENGTH_BYTES + joined.readUInt32BE();
  return { value: JSON.parse(joined.toString("utf8", LENGTH_BYTES, end)), bytes: joined.subarray(end) };
}

export interface ViewRoomOptions {
  client: TunnelClient;
  /** For this pair of devices in this room (deriveMachineChannelKey). */
  key: string;
  peerDeviceId: string;
  onMessage(body: unknown, bytes: Uint8Array): void;
  /** The other side is there and answers, or is gone. */
  onPeer(there: boolean): void;
}

/**
 * Two devices in a room on the User's server, for what is only worth
 * something at once: a live picture and her input. Bodies and bytes are
 * sealed; a message is taken once, in the connection it was meant for, so the
 * server cannot play an old one again (a click, what she typed). What was on
 * its way when a side fell silent comes too late, and is not taken either.
 */
export class ViewRoom {
  private readonly key: Buffer;
  private own = randomUUID();
  private peer?: string;
  private sent = 0;
  /** The last message heard of each connection of the other side. */
  private readonly heard = new Map<string, number>();
  /** Of a message in several parts, those that came. */
  private parts: Buffer[] = [];
  private readonly beating = setInterval(() => this.beat(), BEAT_MS);
  /** When the server last said anything, and the other side. */
  private heardAt = Date.now();
  private peerHeardAt = 0;

  constructor(private readonly options: ViewRoomOptions) {
    this.key = Buffer.from(options.key, "base64url");
    this.beating.unref();
    const { client, peerDeviceId } = options;
    client.on("message", ({ ciphertext }) => {
      this.hear();
      this.take(ciphertext);
    });
    client.on("peer", (event) => {
      this.hear();
      if (event.type === "ready") {
        this.renew();
        if (event.peers.some(({ deviceId }) => deviceId === peerDeviceId)) this.greet();
      } else if (event.type === "peer-connected" && event.peer.deviceId === peerDeviceId) {
        this.leftBy();
        this.greet();
      } else if (event.type === "peer-disconnected" && event.peer.deviceId === peerDeviceId || event.type === "peer-not-connected") this.leftBy();
    });
    client.on("state", (state) => {
      if (state === "connected") this.heardAt = Date.now();
      else this.leftBy();
    });
    client.on("error", () => undefined);
  }

  /** Lost when the other side is not there: it is asked for anew by whoever still wants it. */
  send(body: unknown, bytes: Uint8Array = new Uint8Array()): void {
    if (!this.peer) return;
    const message = join(JSON.stringify(body), bytes);
    if (message.length > MESSAGE_BYTES_MAX) return;
    for (let at = 0; at < message.length; at += PART_BYTES) {
      const more = at + PART_BYTES < message.length;
      this.post({ from: this.own, to: this.peer, n: ++this.sent, ...(more ? { more } : {}) }, message.subarray(at, at + PART_BYTES));
    }
  }

  close(): void {
    clearInterval(this.beating);
    this.leftBy();
    this.options.client.close();
  }

  // ---------------------------------------------------------------------------

  private beat(): void {
    const { client } = this.options;
    if (client.currentState() !== "connected") return;
    const now = Date.now();
    if (now - this.heardAt > SILENT_MS) {
      // Not even the server answers: this connection leads nowhere.
      this.renew();
      client.close();
      client.connect().catch(() => undefined);
      return;
    }
    if (this.peer && now - this.peerHeardAt > SILENT_MS) this.renew();
    if (this.peer) this.post({ from: this.own, to: this.peer, n: ++this.sent });
    else this.greet();
  }

  private hear(): void {
    // It waited on the way, or this program did: it comes too late.
    if (Date.now() - this.heardAt > SILENT_MS) this.renew();
    this.heardAt = Date.now();
  }

  private renew(): void {
    this.leftBy();
    this.own = randomUUID();
    this.sent = 0;
    this.heard.clear();
  }

  private greet(): void {
    this.post({ from: this.own, n: ++this.sent });
  }

  private leftBy(): void {
    this.parts = [];
    if (!this.peer) return;
    this.peer = undefined;
    this.options.onPeer(false);
  }

  private post(head: Head, bytes: Uint8Array = new Uint8Array()): void {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(CIPHER, this.key, nonce);
    const sealed = Buffer.concat([nonce, cipher.update(join(JSON.stringify(head), bytes)), cipher.final(), cipher.getAuthTag()]);
    this.options.client.sendCiphertext({ logicalMessageId: `${head.n}`, ciphertext: sealed.toString("base64"), to: this.options.peerDeviceId }).catch(() => undefined);
  }

  private take(ciphertext: string): void {
    const opened = this.open(ciphertext);
    if (!opened) return;
    const { head, bytes } = opened;
    if (head.from === this.own || head.n <= (this.heard.get(head.from) ?? 0)) return;
    this.heard.set(head.from, head.n);
    if (head.to === undefined) {
      // It does not know this connection yet.
      this.post({ from: this.own, to: head.from, n: ++this.sent });
      return;
    }
    if (head.to !== this.own) return;
    this.peerHeardAt = Date.now();
    if (this.peer !== head.from) {
      this.leftBy();
      this.peer = head.from;
      // Its answer to the greeting says who it is; it is told the same way.
      if (bytes.length === 0) this.post({ from: this.own, to: head.from, n: ++this.sent });
      this.options.onPeer(true);
    }
    if (bytes.length === 0) return;
    this.parts.push(bytes);
    if (head.more) return;
    const message = split(Buffer.concat(this.parts));
    this.parts = [];
    this.options.onMessage(message.value, message.bytes);
  }

  private open(ciphertext: string): { head: Head; bytes: Buffer } | undefined {
    try {
      const sealed = Buffer.from(ciphertext, "base64");
      const decipher = createDecipheriv(CIPHER, this.key, sealed.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES });
      decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
      const { value, bytes } = split(Buffer.concat([decipher.update(sealed.subarray(NONCE_BYTES, -TAG_BYTES)), decipher.final()]));
      return { head: value as Head, bytes };
    } catch {
      // Not of the device this room is shared with.
      return undefined;
    }
  }
}

/** The room beside the one two devices meet in for everything else. */
export async function openViewRoom({ pairing, createClient, identity, peer, ...handlers }: Pick<ViewRoomOptions, "onMessage" | "onPeer"> & {
  pairing: MobilePairingPackage;
  createClient(pairing: MobilePairingPackage): TunnelClient | undefined;
  identity(): Promise<DeviceIdentityRecord>;
  peer: { deviceId: string; publicKeyDerBase64: string };
}): Promise<ViewRoom> {
  const room = pageViewRoom(pairing.rendezvousId);
  const key = deriveMachineChannelKey(await identity(), peer.publicKeyDerBase64, room);
  const client = createClient({ ...pairing, rendezvousId: room });
  if (!client) throw new Error("This room is not on the User's server.");
  const view = new ViewRoom({ client, key, peerDeviceId: peer.deviceId, ...handlers });
  client.connect().catch(() => undefined);
  return view;
}
