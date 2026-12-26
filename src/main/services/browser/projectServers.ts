import type { BrowserDevServers, BrowserServerCommand } from "../../../shared/browser";
import { DevServers } from "./devServers";
import { devServerCommandLine } from "./launchConfig";

export interface ProjectServersDependencies {
  projectRoot(conversationId: string): Promise<string>;
  /** What the panel of a chat that asked for them shows now. */
  changed(conversationId: string, servers: BrowserDevServers): void;
  /** One the User started in a chat answers at this address. */
  answers(conversationId: string, url: string): Promise<void>;
  log(event: string, payload: Record<string, unknown>): void;
}

/** The dev servers of the chats' projects as the User's panel shows and runs them. */
export class ProjectServers {
  readonly devServers: DevServers;
  /** The chats whose panels asked for a project's servers. */
  private readonly viewers = new Map<string, Set<string>>();

  constructor(private readonly deps: ProjectServersDependencies) {
    this.devServers = new DevServers((root) => {
      void this.emit(root).catch((error: Error) => deps.log("browser.servers-not-shown", { message: error.message }));
    });
  }

  async list(conversationId: string): Promise<BrowserDevServers> {
    const root = await this.deps.projectRoot(conversationId);
    const viewers = this.viewers.get(root) ?? new Set<string>();
    this.viewers.set(root, viewers.add(conversationId));
    return this.devServers.list(root);
  }

  async command(conversationId: string, command: BrowserServerCommand): Promise<void> {
    const root = await this.deps.projectRoot(conversationId);
    switch (command.type) {
      case "start": {
        const server = await this.devServers.find(root, command.name);
        // The file may have changed since the User read it: what she saw is what runs.
        if (devServerCommandLine(server, root) !== command.command) {
          await this.emit(root);
          throw new Error(`The command of "${command.name}" has changed. Look at it, then start it.`);
        }
        const { url, ready } = await this.devServers.start(root, server);
        // One that ended before it answered says why in the list.
        void ready.then((up) => up ? this.deps.answers(conversationId, url) : undefined)
          .catch((error: Error) => this.deps.log("browser.server-page-not-opened", { message: error.message }));
        return;
      }
      case "stop": return this.devServers.stop(root, command.name);
      case "stop-all": return this.devServers.stopAll(root);
      case "auto-verify": return this.devServers.setAutoVerify(root, command.enabled);
      case "create-config": return this.devServers.createConfig(root);
    }
  }

  /** `folder`: the chat's own, which goes with it, and the servers started
   *  there; a project's are other chats' too. */
  forgetChat(conversationId: string, folder: string): void {
    for (const viewers of this.viewers.values()) viewers.delete(conversationId);
    void this.devServers.stopAll(folder).catch((error: Error) => this.deps.log("browser.servers-not-stopped", { message: error.message }));
  }

  private async emit(root: string): Promise<void> {
    const viewers = this.viewers.get(root);
    if (!viewers?.size) return;
    const servers = await this.devServers.list(root);
    for (const conversationId of viewers) this.deps.changed(conversationId, servers);
  }
}
