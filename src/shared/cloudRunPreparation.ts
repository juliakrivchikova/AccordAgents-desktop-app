import type { MachineRecord } from "./machineLink";
import type { CloudCliKind } from "./types";

/** Saved user intent, independent of enrollment, connectivity and provider login. */
export interface CloudRunSelection {
  instanceId?: string;
}

export function cloudRunSelection(value: unknown): CloudRunSelection | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const instanceId = (value as CloudRunSelection).instanceId;
  return typeof instanceId === "string" && instanceId.trim() ? { instanceId: instanceId.trim() } : {};
}

/** Whether a CLI runs on a cloud machine: installed and signed in there. */
export function isCloudCliKind(value: unknown): value is CloudCliKind {
  return value === "codex-cli" || value === "claude-code" || value === "grok-cli";
}

export interface PrepareCloudRunRequest {
  operationId: string;
  provider: CloudCliKind;
  instanceId?: string;
}

export interface CloudRunPreparationProgress {
  operationId: string;
  message: string;
  authUrl?: string;
  authCode?: string;
  authProvider?: CloudCliKind;
  authRequestId?: string;
}

export interface CloudRunPreparationState extends CloudRunPreparationProgress {
  provider: PrepareCloudRunRequest["provider"];
  instanceId?: string;
  phase: "preparing" | "ready" | "error";
  machine?: MachineRecord;
}

export interface PrepareCloudRunResult {
  machine: MachineRecord;
}
