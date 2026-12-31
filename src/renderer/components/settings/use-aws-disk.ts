import { useCallback, useEffect, useRef, useState } from "react";
import type { AwsDiskChangeResult, AwsDiskChosenWork, AwsDiskCleanCategory, AwsDiskLockReason, AwsDiskReport, AwsDiskWorkReason } from "../../../shared/types";
import { cleanError } from "./aws-shared";
import { useMachineFiles } from "./machine-files-api";
import { t, type AppText } from "../../lib/i18n";

/** Below this, the disk section says so in red: updates and agents fail
 *  under about 2 GB, and a busy day of logs fills a gigabyte or two. */
export const AWS_DISK_LOW_BYTES = 5_000_000_000;

/** Sizes the way Finder shows them: decimal, one decimal place from GB. A
 *  value that rounds up to the next unit is said in that unit. */
export function formatBytes(bytes: number): string {
  if (bytes >= 999_500_000) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 999_500) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** Why the machine kept a file, in the words the file browser uses. */
export const LOCK_TEXT: Record<AwsDiskLockReason, AppText | undefined> = {
  "system": undefined,
  "sign-ins": "holds the agents' sign-ins",
  "agent-tools": "in use by the agents",
  "program": "the program's own files",
  "running-version": "running now",
  "qa-browser": "the browser for QA",
  "other-program": "another computer's program",
  "in-use": "in use right now",
  "worktree-elsewhere": "a member's worktree outside it belongs to it",
  "unreadable": "git could not read it",
  "worktree": "has a member's worktree",
  "changes": "has uncommitted changes",
  "unpushed": "has commits not pushed anywhere",
  "repository": "part of a git project; only the whole project can go"
};

/** The work a folder holds that goes with it, as its mark says it. */
export const WORK_TEXT: Record<AwsDiskWorkReason, AppText> = {
  "worktree": "member's worktree",
  "changes": "uncommitted changes",
  "unpushed": "unpushed commits"
};

/** What a change left in place and why, in one sentence each. */
export function keptText(failed: AwsDiskChangeResult["failed"]): string | undefined {
  if (!failed.length) return undefined;
  const parts: string[] = [];
  const locked = failed.flatMap((failure) => failure.reason === "error" ? [] : [failure.reason]);
  if (locked.length) {
    const reasons = [...new Set(locked.map((reason) => t(LOCK_TEXT[reason] ?? "protected")))].join("; ");
    parts.push(t(locked.length === 1 ? "{count} item stayed: {reasons}." : "{count} items stayed: {reasons}.", { count: locked.length, reasons }));
  }
  const errors = failed.filter((failure) => failure.reason === "error");
  if (errors.length) {
    const messages = [...new Set(errors.map((failure) => failure.message ?? t("could not be removed")))].join("; ");
    parts.push(t(errors.length === 1 ? "{count} item could not be removed: {messages}." : "{count} items could not be removed: {messages}.", { count: errors.length, messages }));
  }
  return parts.join(" ");
}

/**
 * The machine's disk as last measured, measured again by itself when the
 * page opens and the last measurement is old, and after every change. A
 * change applies its result at once (free space, the category it emptied)
 * and the full picture follows from the next measurement.
 */
export function useAwsDisk(running: boolean) {
  const api = useMachineFiles();
  const [report, setReport] = useState<AwsDiskReport>();
  const [measuring, setMeasuring] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const measure = useCallback(async (refresh = false): Promise<void> => {
    setMeasuring(true);
    setError(undefined);
    try {
      const next = await api.disk({ refresh });
      if (mounted.current) setReport(next);
    } catch (cause) {
      if (mounted.current) setError(cleanError(cause));
    } finally {
      if (mounted.current) setMeasuring(false);
    }
  }, [api]);
  useEffect(() => { if (running) void measure(); }, [running, measure]);

  /** What a change did, shown before the next measurement arrives. */
  const applyChange = (result: AwsDiskChangeResult, emptied?: AwsDiskCleanCategory): void => {
    setReport((current) => current ? {
      ...current,
      ...result.space,
      categories: current.categories.map((category) => category.id === emptied
        ? { ...category, bytes: Math.max(0, category.bytes - result.freedBytes), cleanableBytes: 0 }
        : category)
    } : current);
    void measure(true);
  };
  const clean = async (category: AwsDiskCleanCategory): Promise<AwsDiskChangeResult> => {
    const result = await api.clean(category);
    if (mounted.current) applyChange(result, category);
    return result;
  };
  const remove = async (paths: string[], withWork: AwsDiskChosenWork = {}): Promise<AwsDiskChangeResult> => {
    const result = await api.remove(paths, Object.keys(withWork).length ? { withWork } : undefined);
    if (mounted.current) applyChange(result);
    return result;
  };
  return { report, measuring, error, measure, clean, remove };
}

export type AwsDiskControl = ReturnType<typeof useAwsDisk>;
