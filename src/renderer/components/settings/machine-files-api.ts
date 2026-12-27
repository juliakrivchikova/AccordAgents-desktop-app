import { createContext, useContext } from "react";
import type {
  AwsDiskChangeResult, AwsDiskChosenWork, AwsDiskCleanCategory, AwsDiskListing, AwsDiskReport, AwsInstanceProjectProgress, AwsInstanceProjects
} from "../../../shared/types";

/**
 * What the Projects and Disk sections ask of a machine, so the same sections
 * serve the AWS instance's page and a remote VM's (the User, 2026-12-19:
 * «чтобы было единообразно сделано»). `place` is how their texts name it.
 */
export interface MachineFilesApi {
  place: "instance" | "VM";
  disk(options?: { refresh?: boolean }): Promise<AwsDiskReport>;
  clean(category: AwsDiskCleanCategory): Promise<AwsDiskChangeResult>;
  list(path?: string): Promise<AwsDiskListing>;
  remove(paths: string[], options?: { withWork?: AwsDiskChosenWork }): Promise<AwsDiskChangeResult>;
  projects(): Promise<AwsInstanceProjects>;
  add(localPath: string): Promise<void>;
  cancel(localPath: string): Promise<void>;
  onProgress(callback: (progress: AwsInstanceProjectProgress) => void): () => void;
}

/** The configured AWS instance. */
export const AWS_INSTANCE_FILES: MachineFilesApi = {
  place: "instance",
  disk: (options) => window.consensus.getAwsInstanceDisk(options),
  clean: (category) => window.consensus.cleanAwsInstanceDisk(category),
  list: (path) => window.consensus.listAwsInstanceFiles(path),
  remove: (paths, options) => window.consensus.deleteAwsInstanceFiles(paths, options),
  projects: () => window.consensus.listAwsInstanceProjects(),
  add: (localPath) => window.consensus.addAwsInstanceProject(localPath),
  cancel: (localPath) => window.consensus.cancelAwsInstanceProjectAdd(localPath),
  onProgress: (callback) => window.consensus.onAwsInstanceProjectProgress(callback)
};

/** A remote VM, by its machine id. */
export function remoteVmFiles(machineId: string): MachineFilesApi {
  return {
    place: "VM",
    disk: (options) => window.consensus.getMachineDisk(machineId, options),
    clean: (category) => window.consensus.cleanMachineDisk(machineId, category),
    list: (path) => window.consensus.listMachineFiles(machineId, path),
    remove: (paths, options) => window.consensus.deleteMachineFiles(machineId, paths, options),
    projects: () => window.consensus.listMachineProjects(machineId),
    add: (localPath) => window.consensus.addMachineProject(machineId, localPath),
    cancel: (localPath) => window.consensus.cancelMachineProjectAdd(machineId, localPath),
    onProgress: (callback) => window.consensus.onMachineProjectProgress((progress) => { if (progress.machineId === machineId) callback(progress); })
  };
}

export const MachineFilesContext = createContext<MachineFilesApi>(AWS_INSTANCE_FILES);

export const useMachineFiles = (): MachineFilesApi => useContext(MachineFilesContext);
