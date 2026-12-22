import { useEffect, useState } from "react";

/** True once what stands with `scope` (a chat) is on screen: what is put
 *  there from then on arrives, what came with it does not. */
export function useSettled(scope: string): boolean {
  const [settled, setSettled] = useState<string>();
  useEffect(() => setSettled(scope), [scope]);
  return settled === scope;
}

/** The motion of an item that others join while they are on screen (a notice,
 *  a question above the composer): it rises in only if `arrives` (useSettled)
 *  held when it was put there. */
export function useArrivalClass(arrives: boolean): string | undefined {
  const [arrived] = useState(arrives);
  return arrived ? "ui-motion-rise" : undefined;
}
