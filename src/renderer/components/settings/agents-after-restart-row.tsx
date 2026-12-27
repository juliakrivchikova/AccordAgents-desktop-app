import type { AgentsAfterRestart } from "../../../shared/cutMembers";
import { AppSelect } from "../primitives";

interface AgentsAfterRestartRowProps {
  choice: AgentsAfterRestart;
  onChange: (choice: AgentsAfterRestart) => Promise<void>;
}

const CHOICES: Array<{ value: AgentsAfterRestart; label: string }> = [
  { value: "ask", label: "Ask" },
  { value: "always", label: "Restart them" },
  { value: "never", label: "Leave them stopped" }
];

export const AgentsAfterRestartRow = ({ choice, onChange }: AgentsAfterRestartRowProps): JSX.Element => (
  <>
    <div className="gen-card-divider" />
    <div className="gen-row">
      <div className="gen-row-text">
        <div className="gen-row-title">Agents after a restart</div>
        <div className="gen-row-desc">What to do with agents that were working on this computer when the app closed.</div>
      </div>
      <AppSelect
        size="sm"
        placeholder=""
        ariaLabel="Agents after a restart"
        value={choice}
        options={CHOICES}
        testId="agents-after-restart"
        onValueChange={(value) => void onChange(value as AgentsAfterRestart)}
      />
    </div>
  </>
);
