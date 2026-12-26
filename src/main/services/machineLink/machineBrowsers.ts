import { machineSigningKey } from "../../../shared/machineLink";
import type { MachineBrowserAsk, MachineBrowserBody, MachineBrowserNews } from "../../../shared/machineBrowser";
import type { BrowserMachine } from "../browser/machineTabs";
import { openViewRoom, type ViewRoom, type ViewRoomOptions } from "../viewRoom";
import type { MachineLinkDependencies } from "./dependencies";
import type { MachineConnection } from "./types";
import type { MachineLinkModules } from "./modules";

type NewsListener = (machineId: string, news: MachineBrowserNews) => void;

/** The browsers of machines' members, in the User's panel (services/browser/machineTabs.ts). */
export class MachineBrowsers {
  private readonly listeners = new Set<NewsListener>();

  constructor(
    private readonly link: Pick<MachineLinkModules, "machineConnections" | "machineMessages">,
    private readonly deps: Pick<MachineLinkDependencies, "options">
  ) {}

  /** Undefined until the machines were read. */
  machines(): BrowserMachine[] | undefined {
    const { connections, enrolled, loaded } = this.link.machineConnections;
    if (!loaded) return undefined;
    const records = new Map([...enrolled.values(), ...[...connections.values()].map(({ record }) => record)].map((record) => [record.id, record]));
    return [...records.values()].map(({ id, name, lastHello }) => ({
      id, name, connected: this.link.machineConnections.isMachineConnected(id), hasBrowser: lastHello?.browserSupported === true
    }));
  }

  onNews(listener: NewsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  receive(connection: MachineConnection, { message }: MachineBrowserBody): void {
    if (message?.from !== "machine") return;
    for (const listener of this.listeners) listener(connection.record.id, message.news);
  }

  async ask(machineId: string, requestId: string, ask: MachineBrowserAsk): Promise<void> {
    const connection = this.link.machineConnections.connections.get(machineId);
    if (!connection) throw new Error("This machine is not connected.");
    await this.link.machineMessages.send(connection, { type: "machine.browser", message: { from: "computer", requestId, ask } });
  }

  /** The room of the live picture of a machine's page (shared/pageView.ts). */
  async openViewRoom(machineId: string, handlers: Pick<ViewRoomOptions, "onMessage" | "onPeer">): Promise<ViewRoom> {
    const connection = this.link.machineConnections.connections.get(machineId);
    const publicKeyDerBase64 = connection && machineSigningKey(connection.record);
    if (!connection?.record.deviceId || !publicKeyDerBase64) throw new Error("This machine is not connected.");
    const { createClient, deviceIdentity } = this.deps.options;
    return openViewRoom({
      pairing: connection.pairing, createClient: (pairing) => createClient?.(pairing), identity: () => deviceIdentity.getOrCreateDeviceIdentity(),
      peer: { deviceId: connection.record.deviceId, publicKeyDerBase64 }, ...handlers
    });
  }
}
