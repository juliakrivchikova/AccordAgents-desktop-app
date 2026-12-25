import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { Button } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { Option, Options } from "../kit/option";
import { Sheet } from "../kit/sheet";
import { Avatar } from "../members/avatar";
import type { Member } from "../protocol/chats";
import type { MemberOption } from "./setup";

/** A main session goes by its provider's mark, a member by its picture. */
export const Face = ({ member }: { member: Member }): JSX.Element => member.roleConfigId === MAIN_SESSION_ROLE_ID
  ? <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-ui-panel"><ProviderMark provider={member.kind} size={16} /></span>
  : <Avatar member={member} className="size-6 text-small" />;

interface MembersSheetProps {
  options: readonly MemberOption[];
  onToggle: (configId: string) => void;
}

/** The layer "members" of a classic chat: who starts in it. */
export const MembersSheet = ({ options, onToggle }: MembersSheetProps): JSX.Element => {
  const nav = useNav();
  return (
    <Layer name="members">
      {() => (
        <Sheet title="Members" footer={<Button variant="primary" onClick={nav.close}>Done</Button>}>
          <Options many label="Members">
            {options.map(({ id, member, about, checked, reason }) => (
              <Option key={id} checked={checked} disabled={reason !== undefined} onSelect={() => onToggle(id)}
                title={<span className="flex items-center gap-2"><Face member={member} />{member.displayName}</span>}
                note={[...about, reason].map((line) => line && <span key={line} className="block">{line}</span>)} />
            ))}
          </Options>
        </Sheet>
      )}
    </Layer>
  );
};
