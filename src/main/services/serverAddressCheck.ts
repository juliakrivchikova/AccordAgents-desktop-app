import { createSocket } from "node:dgram";
import { addressAllowed } from "../../shared/hubSetup";
import { resolveCurrentPublicIp } from "./awsEc2Client";

const CHECK_EVERY_MS = 30_000;
const ANSWER_TIMEOUT_MS = 10_000;

/**
 * Whether the server keeps this computer out because its network's address
 * is not among the allowed ones. The server and AWS's firewall give such an
 * address no answer at all, so from here it looks like any outage; the list
 * set at the server's setup and the address the network shows tell the two
 * apart. It asks the server itself, and only one with a list: an app that
 * just started or stands idle notices an outage in no other way.
 */
export class ServerAddressCheck {
  private refused?: string;
  private timer?: ReturnType<typeof setTimeout>;
  /** The newest check: an older one ending later (the server changed) is dropped. */
  private newest = 0;

  constructor(private readonly deps: {
    server: () => Promise<{ url: string; allowedAddresses?: readonly string[] } | undefined>;
    /** The address the server sees this computer at (undefined: not known);
     *  fails when it cannot be asked now. */
    addressSeenBy: (url: string) => Promise<string | undefined>;
    onChanged: () => void;
    log: (event: string, payload: Record<string, unknown>) => void;
    fetchImpl?: typeof fetch;
    everyMs?: number;
  }) {}

  /** The address the server does not let in; undefined: not known to be refused. */
  refusedAddress(): string | undefined {
    return this.refused;
  }

  /** Checks now and then on its own; called again when the server changes. */
  start(): void {
    clearTimeout(this.timer);
    this.newest += 1;
    void this.check(this.newest);
  }

  private async check(round: number): Promise<void> {
    // Settings that could not be read this time change nothing.
    const refused = await this.read().catch(() => this.refused);
    if (round !== this.newest) return;
    if (refused !== this.refused) {
      this.refused = refused;
      this.deps.log("hub.address-check", { refused: refused !== undefined });
      this.deps.onChanged();
    }
    this.timer = setTimeout(() => void this.check(round), this.deps.everyMs ?? CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  private async read(): Promise<string | undefined> {
    const server = await this.deps.server();
    if (!server?.allowedAddresses?.length || await this.answers(server.url)) return undefined;
    // An address that could not be asked this time (offline, or the service
    // is down) leaves what was known until the server answers.
    const address = await this.deps.addressSeenBy(server.url).catch(() => this.refused);
    return !address || addressAllowed(server.allowedAddresses, address) ? undefined : address;
  }

  private async answers(url: string): Promise<boolean> {
    try {
      await (this.deps.fetchImpl ?? fetch)(`${url}/v1/health`, { signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) });
      return true;
    } catch {
      return false;
    }
  }
}

/** This network's public address, when the server sees that one too: a VPN
 *  that carries only the server's traffic (or all but it) shows the server
 *  another address, which nothing here can tell. */
export async function addressSeenBy(url: string): Promise<string | undefined> {
  const [toServer, toOthers] = await Promise.all([leavesFrom(new URL(url).hostname), leavesFrom("checkip.amazonaws.com")]);
  return toServer === toOthers ? resolveCurrentPublicIp() : undefined;
}

/** The computer's own address its traffic to a host leaves from, so which
 *  network carries it. A connected UDP socket only picks the way; nothing is sent. */
function leavesFrom(host: string): Promise<string> {
  const socket = createSocket("udp4");
  return new Promise<string>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket.address().address));
    socket.connect(443, host);
  }).finally(() => socket.close());
}
