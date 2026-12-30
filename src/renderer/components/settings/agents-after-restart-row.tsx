import type { AgentsAfterRestart } from "../../../shared/cutMembers";
import { AppSelect } from "../primitives";
import { t, useLocale, type AppText } from "../../lib/i18n";

interface AgentsAfterRestartRowProps {
  choice: AgentsAfterRestart;
  onChange: (choice: AgentsAfterRestart) => Promise<void>;
}

const CHOICES: Array<{ value: AgentsAfterRestart; label: AppText }> = [
  { value: "ask", label: "Ask" },
  { value: "always", label: "Restart them" },
  { value: "never", label: "Leave them stopped" }
];

export const AgentsAfterRestartRow = ({ choice, onChange }: AgentsAfterRestartRowProps): JSX.Element => {
  useLocale();
  return (
    <>
      <div className="gen-card-divider" />
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Agents after a restart")}</div>
          <div className="gen-row-desc">{t("What to do with agents that were working on this computer when the app closed.")}</div>
        </div>
        <AppSelect
          size="sm"
          placeholder=""
          ariaLabel={t("Agents after a restart")}
          value={choice}
          options={CHOICES.map((option) => ({ ...option, label: t(option.label) }))}
          testId="agents-after-restart"
          onValueChange={(value) => void onChange(value as AgentsAfterRestart)}
        />
      </div>
    </>
  );
};
