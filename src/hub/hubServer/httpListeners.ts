import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { HEARTBEAT_MS } from "./constants";
import { certStamp } from "./httpsCertificate";
import { addressAllowed } from "../../shared/hubSetup";
import { isCertificateCheck } from "./allowedAddresses";
import type { HubServerModules } from "./modules";
import type { HubServerDependencies } from "./dependencies";

/** The ports the server listens on. */
export class HttpListeners {
  private heartbeat?: ReturnType<typeof setInterval>;
  private servers: Server[] = [];

  constructor(
    private readonly server: Pick<HubServerModules, "liveSockets" | "requestRouter" | "rooms">,
    private readonly deps: Pick<HubServerDependencies, "options">
  ) {}

  /** Plain HTTP. In production it answers only the certificate challenge
   *  and the health check (`openOnly`); the rest needs TLS. Tests and local
   *  runs serve everything. */
  listenHttp(port: number, host?: string, options: { openOnly?: boolean } = {}): Promise<Server> {
    const server = createHttpServer((request, response) => {
      // Another address gets nothing, not even an answer: the connection ends.
      if (!this.allowed(request.socket.remoteAddress) && !isCertificateCheck(request.url)) return void request.socket.destroy();
      void this.server.requestRouter.handle(request, response, options.openOnly === true);
    });
    if (!options.openOnly) {
      server.on("upgrade", (request, socket, head) => {
        if (!this.allowed(request.socket.remoteAddress)) return void socket.destroy();
        void this.server.liveSockets.upgrade(request, socket, head);
      });
    }
    return this.listen(server, port, host);
  }

  private allowed(remote: string | undefined): boolean {
    const list = this.deps.options.allowedAddresses;
    return !list || addressAllowed(list, remote);
  }

  /** HTTPS with the certificate on disk, re-read when it is renewed. A
   *  certificate that cannot be used (left empty by a sudden stop) leaves the
   *  port without one until a good one is written, and the hub runs on: plain
   *  HTTP keeps serving the certificate check, so certbot's renewal or the
   *  setup run again can issue a new one (most often the service's start has
   *  already put back the copy certbot holds). */
  listenHttps(port: number, files: { cert: string; key: string }, host?: string): Promise<Server> {
    const load = () => ({ cert: readFileSync(files.cert), key: readFileSync(files.key) });
    const server = createHttpsServer({}, (request, response) => void this.server.requestRouter.handle(request, response));
    try {
      server.setSecureContext(load());
    } catch (error) {
      this.deps.options.debugLog?.("hub.tls.unreadable", { message: error instanceof Error ? error.message : String(error) });
    }
    // Ended before TLS: another address is not even shown the certificate.
    server.on("connection", (socket: import("node:net").Socket) => { if (!this.allowed(socket.remoteAddress)) socket.destroy(); });
    server.on("upgrade", (request, socket, head) => void this.server.liveSockets.upgrade(request, socket, head));
    let stamp = certStamp(files);
    const reload = setInterval(() => {
      const next = certStamp(files);
      if (next === stamp) return;
      try {
        server.setSecureContext(load());
        stamp = next;
        this.deps.options.debugLog?.("hub.tls.reloaded", {});
      } catch (error) {
        this.deps.options.debugLog?.("hub.tls.reload-failed", { message: error instanceof Error ? error.message : String(error) });
      }
    }, 60_000);
    reload.unref();
    server.on("close", () => clearInterval(reload));
    return this.listen(server, port, host);
  }

  private listen(server: Server, port: number, host?: string): Promise<Server> {
    this.heartbeat ??= setInterval(() => this.server.liveSockets.beat(), HEARTBEAT_MS);
    this.heartbeat.unref?.();
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        this.servers.push(server);
        resolve(server);
      });
    });
  }

  /**
   * Stops listening and closes every connection now: a phone's long wait
   * for news, a keep-alive connection, a live socket. A request waiting on
   * one of them would otherwise keep the program running long after a stop
   * (the service manager then waits for its kill timeout).
   */
  async close(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    for (const socket of this.server.liveSockets.live.keys()) socket.terminate();
    this.server.liveSockets.live.clear();
    for (const members of this.server.rooms.members.values()) for (const member of members.values()) member.socket.terminate();
    this.server.rooms.members.clear();
    const closed = Promise.all(this.servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    for (const server of this.servers) (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
    await closed;
    this.servers = [];
  }
}
