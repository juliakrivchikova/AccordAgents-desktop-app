import { useMemo } from "react";
import { sessionsViewNames, type SessionsViewNames } from "../../shared/sessionsViewText";
import { useStore } from "../data/store";
import { usePhone } from "./nav";

/** How the open chat names its members, those that have left it too: by their tasks. Undefined in a chat that uses handles. */
export const useNames = (): SessionsViewNames | undefined => {
  const known = useStore(usePhone().sessions, (sessions) => sessions && {
    main: sessions.main.handle,
    titles: [...sessions.members.values()].map(({ handle, title }): [string, string] => [handle, title])
  });
  return useMemo(() => known && sessionsViewNames(known.main, known.titles), [known]);
};
