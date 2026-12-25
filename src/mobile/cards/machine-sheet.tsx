import { DesktopTowerIcon } from "@phosphor-icons/react";
import { useState } from "react";
import {
  MACHINE_REMOVE_DETAIL, MACHINE_REMOVE_OPTION, MACHINE_START_CONFIRM, MACHINE_START_SHORT, machineRemoveDescription, machineRemoveTitle, machineStartFacts, machineStartTitle
} from "../../shared/machineStartTexts";
import { useNav, usePhone } from "../app/nav";
import type { MachineStart } from "../data/machine-starts";
import { Button } from "../kit/button";
import { Sheet } from "../kit/sheet";
import { StatusLine } from "../kit/status";

/** A machine that waits for her word to start. Removing it asks once more in the same place. */
export const MachineSheet = ({ start, inChat }: { start: MachineStart; inChat: boolean }): JSX.Element => {
  const nav = useNav();
  const { machineStarts } = usePhone();
  const [removes, setRemoves] = useState(false);
  const { machineName, online = false, answer } = start;
  const act = answer && "act" in answer ? answer : undefined;
  const failure = answer && "failure" in answer ? answer.failure : undefined;
  const { requested, newNetwork, lastSeen } = machineStartFacts(start);
  const send = (what: "confirm" | "remove"): void => void machineStarts.answer(start, what);
  const buttonOf = (what: "confirm" | "remove") => ({ busy: act?.act === what, disabled: act !== undefined, onClick: () => send(what) });
  const title = removes ? machineRemoveTitle(machineName) : machineStartTitle(machineName);
  const mark = <DesktopTowerIcon size={20} aria-hidden className="shrink-0 text-ui-text-2" />;
  if (act?.state === "taken") {
    return (
      <Sheet title={title} start={mark} footer={<Button className="text-answer" onClick={nav.close}>{inChat ? "Back to chat" : "Done"}</Button>}>
        <StatusLine tone="success" mark="dot">{act.act === "confirm" ? "Confirmed. The machine starts now." : "Removed."}</StatusLine>
      </Sheet>
    );
  }
  return (
    <Sheet title={title} start={mark} footer={removes ? (
      <>
        <Button variant="danger" className="text-answer" {...buttonOf("remove")}>Remove</Button>
        <Button className="text-answer" disabled={act !== undefined} onClick={() => setRemoves(false)}>Cancel</Button>
      </>
    ) : (
      <>
        <Button variant="primary" className="w-full text-answer" {...buttonOf("confirm")}>{MACHINE_START_CONFIRM}</Button>
        <Button variant="danger" className="w-full flex-col gap-0.5 text-answer" disabled={act !== undefined} onClick={() => setRemoves(true)}>
          {MACHINE_REMOVE_OPTION}<span className="text-note text-ui-text-2">{MACHINE_REMOVE_DETAIL}</span>
        </Button>
      </>
    )}>
      <div className="grid gap-2.5 text-body">
        {failure && <StatusLine tone="danger">{failure}</StatusLine>}
        {removes ? <p>{machineRemoveDescription(true, online)}</p> : (
          <>
            <p>{MACHINE_START_SHORT}</p>
            <div className="grid gap-1 text-note text-ui-text-2">
              <p>Remote VM. {requested}.</p>
              {newNetwork !== undefined && <p className="text-ui-warning">From a new network {newNetwork}</p>}
              {lastSeen && <p>{lastSeen}.</p>}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
};
