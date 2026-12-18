import { useEffect, useState } from "react";
import { SparkleIcon } from "@phosphor-icons/react";

export function WorkedRow({ workedMs }: { workedMs: number }): JSX.Element {
  return (
    <div className="chat-worked-wrap">
      <div className="chat-worked">
        <SparkleIcon size={13} aria-hidden />
        <span>Worked for {formatWorkedDuration(workedMs)}</span>
      </div>
    </div>
  );
}

export function formatWorkedDuration(workedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(workedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/** Whole seconds since `startedAt`, counting up every second. */
export function useStreamingElapsedSeconds(startedAt: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const handle = globalThis.setInterval(() => setNow(Date.now()), 1000);
    const nodeTimer = handle as unknown as { unref?: () => void };
    nodeTimer.unref?.();
    return () => globalThis.clearInterval(handle);
  }, []);
  const startMs = new Date(startedAt).getTime();
  return Math.max(0, Math.floor((now - startMs) / 1000));
}
