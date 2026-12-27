import { DeviceEventBlobStorage } from "../../deviceEventBlobStorage";
import { HubStorage } from "../../hubStorage";
import { HubMachineJoinStore } from "../../hubMachineJoinStore";
import { HubMachineDiskKeyStore } from "../../hubMachineDiskKeyStore";
import { HubOpsStore } from "../../hubOpsStore";
import { HubClientOpsStore } from "../../hubOpsClient";
import { NativeCommandStore } from "../../nativeCommandStore";
import { MachinePowerStore } from "../../machinePowerStore";
import type { StorageModules } from "../modules";

/** Other stores kept in the same database file. */
export class RelatedStores {
  private hubStorage?: HubStorage;
  private hubMachineJoinStore?: HubMachineJoinStore;
  private hubMachineDiskKeyStore?: HubMachineDiskKeyStore;
  private hubOpsStore?: HubOpsStore;
  private hubClientOpsStore?: HubClientOpsStore;
  private deviceEventBlobStorage?: DeviceEventBlobStorage;

  constructor(private readonly storage: Pick<StorageModules, "schema" | "sqlite">) {}

  private db(init: () => Promise<void> = () => this.storage.schema.init()) {
    return {
      init,
      query: <T>(sql: string) => this.storage.sqlite.queryJson<T>(sql),
      execute: (sql: string) => this.storage.sqlite.runSql(sql)
    };
  }

  nativeCommands(): NativeCommandStore {
    return new NativeCommandStore(this.db());
  }

  machinePower(): MachinePowerStore {
    return new MachinePowerStore(this.db());
  }

  /** The hub's tables: on the hub, its roster, phone pairing, notices and
   *  push subscriptions; on a device that uses one, where it stands with it. */
  hub(): HubStorage {
    return (this.hubStorage ??= new HubStorage(this.db()));
  }

  /** On the User's server: Server links and the machines that claimed them. */
  hubMachineJoin(): HubMachineJoinStore {
    return (this.hubMachineJoinStore ??= new HubMachineJoinStore(this.db(() => this.hub().ensureReady())));
  }

  /** On the User's server: virtual machines' wrapped disk keys and starts. */
  hubMachineDiskKeys(): HubMachineDiskKeyStore {
    return (this.hubMachineDiskKeyStore ??= new HubMachineDiskKeyStore(this.db(() => this.hub().ensureReady())));
  }

  /** This device's operations for the User's server, and its failed sends. */
  hubClientOps(): HubClientOpsStore {
    return (this.hubClientOpsStore ??= new HubClientOpsStore(this.db()));
  }

  /** The server's accepted operations and turns (the User's server only). */
  hubOps(): HubOpsStore {
    return (this.hubOpsStore ??= new HubOpsStore(this.db()));
  }

  /** The User's server's bodies (pictures, avatars); no other device keeps any. */
  deviceEventBlobs(): DeviceEventBlobStorage {
    return (this.deviceEventBlobStorage ??= new DeviceEventBlobStorage(this.db()));
  }
}
