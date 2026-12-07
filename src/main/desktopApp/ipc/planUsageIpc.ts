import { ipcMain } from "electron";
import { isPlanUsageProvider } from "../../../shared/planUsage";
import type { PlanUsageRefreshRequest } from "../../../shared/types";
import type { DesktopApp } from "../desktopApp";

/** The plan usage rings: this computer's CLI accounts and each machine's. */
export function registerPlanUsageIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("plan-usage:get", () => desktopApp.planUsageLink.view());

  ipcMain.handle("plan-usage:refresh", (_event, request: Partial<PlanUsageRefreshRequest> | undefined) => {
    if (!isPlanUsageProvider(request?.provider)) throw new Error("Not a CLI with plan limits.");
    const machineId = typeof request.machineId === "string" && request.machineId.trim() ? request.machineId : undefined;
    const view = desktopApp.planUsageLink.view();
    const latest = (machineId ? view.machines[machineId]?.snapshots : view.local)?.find(snapshot => snapshot.provider === request.provider);
    const now = Date.now(), checked = Date.parse(latest?.checkedAt ?? "");
    if (request.force && !request.userRequested && latest && !latest.invalidated && !latest.needsVerification && !latest.failure && checked <= now && now - checked < 2_000 &&
        !latest.windows.some(w => { const reset = Date.parse(w.resetsAt ?? ""); return reset > checked && reset <= now; })) return { view };
    return desktopApp.planUsageLink.refresh({ provider: request.provider, ...(machineId ? { machineId } : {}), force: request.force === true,
      ...(request.userRequested === true ? { userRequested: true } : {}) });
  });
}
