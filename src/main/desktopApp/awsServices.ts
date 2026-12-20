import { app } from "electron";
import { machineFirstChoiceSteps } from "./machineFirstChoice";
import { CloudRunAwsService } from "../services/cloudRunAws";
import { AwsWorkerSetupService } from "../services/awsWorkerSetup";
import { SET_UP_SERVER_FOR_MACHINES, removeMachine } from "./machines";
import { DESKTOP_LINK_STARTUP_GRACE_MS } from "./usageSignals";
import type { DesktopApp } from "./desktopApp";
import { createAwsMachine } from "./awsMachineJoin";
import { AWS_MACHINE_NAME, awsJoinedEnvironment, operateAwsMachine } from "./awsJoinedMachine";
import { awaitMoveOffSsh } from "./awsMoveOffSsh";

export function createAwsServices(desktopApp: DesktopApp): void {
  /** Resolves once the machine link has started, or could not start. */
  desktopApp.markMachineLinkReady = () => undefined;

  desktopApp.machineLinkReady = new Promise<void>((resolve) => { desktopApp.markMachineLinkReady = resolve; });

  desktopApp.cloudRunAwsService = new CloudRunAwsService(desktopApp.settingsService, {
    appVersion: app.getVersion(),
    // Unknown while the link is still connecting after this desktop started.
    machineConnected: (machineId) => desktopApp.machineLinkService && desktopApp.machineLinkStartedAt !== undefined
      && Date.now() - desktopApp.machineLinkStartedAt >= DESKTOP_LINK_STARTUP_GRACE_MS
      ? desktopApp.machineLinkService.isMachineConnected(machineId) : undefined,
    // An instance deleted in Settings → Machines → AWS instance, or one AWS terminated or no longer
    // has, takes its machines along exactly as Settings → Remove removes one.
    removeMachine: async (machineId) => { await removeMachine(desktopApp, machineId); },
    machinesReady: () => desktopApp.machineLinkReady,
    // A new instance joins the User's server by itself; its machine does its
    // own maintenance when this computer asks through the server.
    joinedLaunch: async (credentials, { clientToken, ...spec }) => createAwsMachine(desktopApp, { name: AWS_MACHINE_NAME, ...spec }, credentials, { clientToken }),
    joinedOperate: (instanceId, operation) => operateAwsMachine(desktopApp, instanceId, operation),
    logger: (event, payload) => {
      void desktopApp.debugLogService.write(event, payload);
    }
  });

  desktopApp.awsWorkerSetupService = new AwsWorkerSetupService(desktopApp.cloudRunAwsService, desktopApp.settingsService, {
    // This desktop's program on that instance; another desktop's does not count.
    installed: (instanceId) => desktopApp.cloudRunAwsService.programInstalledOn(instanceId),
    // An instance set up over SSH by an earlier version: its machines move
    // to the server first (2.9).
    awaitMove: (say) => awaitMoveOffSsh(desktopApp, say, "Try again"),
    ready: async () => { if (!await desktopApp.settingsService.getHubConfig()) throw new Error(SET_UP_SERVER_FOR_MACHINES); },
    joined: {
      environment: (instanceId) => awsJoinedEnvironment(desktopApp, instanceId),
      addEnvironment: async (instanceId) => { await createAwsMachine(desktopApp, { name: AWS_MACHINE_NAME, instanceId }); },
      operate: (machineId, operation, onProgress) => {
        const link = desktopApp.machineLinkService;
        if (!link) return Promise.reject(new Error("The connection to your server has not started yet. Try again in a minute."));
        // Installing the tools can be quiet for minutes at a time.
        return link.operateMachine(machineId, operation, { onProgress, silenceMs: 15 * 60_000 });
      },
      signIn: (machineId, provider, publish) => desktopApp.machineSignIns.run(machineId, provider, publish),
      firstChoice: machineFirstChoiceSteps(desktopApp)
    }
  });

  void desktopApp.awsWorkerSetupService.recoverInterruptedOperation();
}
