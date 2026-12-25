import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { Button } from "../kit/button";
import { Option, Options } from "../kit/option";
import { Sheet } from "../kit/sheet";
import { nameOf, type MembersSetup } from "./setup";

interface MembersSheetProps {
  setup: MembersSetup;
  onToggle: (configId: string) => void;
}

/** The layer "members" of a classic chat: who starts in it with its first member, which is always in. */
export const MembersSheet = ({ setup: { lead, options }, onToggle }: MembersSheetProps): JSX.Element => {
  const nav = useNav();
  return (
    <Layer name="members">
      {() => (
        <Sheet title="Members" footer={<Button variant="primary" onClick={nav.close}>Done</Button>}>
          <Options many label="Members">
            <Option title={nameOf(lead)} note="Always in the chat" checked disabled onSelect={nav.close} />
            {options.map(({ id, name, about, checked, reason }) => (
              <Option key={id} title={name} checked={checked} disabled={reason !== undefined} onSelect={() => onToggle(id)}
                note={[...about, reason].map((line) => line && <span key={line} className="block">{line}</span>)} />
            ))}
          </Options>
        </Sheet>
      )}
    </Layer>
  );
};
