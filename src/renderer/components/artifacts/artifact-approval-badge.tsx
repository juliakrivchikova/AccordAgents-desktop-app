import { ChecksIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { ArtifactApproval } from "../../../shared/types";

// Approval at a glance: unsigned / N of M signed / fully approved.
export function ArtifactApprovalBadge({ approval, compact }: { approval: ArtifactApproval; compact?: boolean }): JSX.Element | null {
  useLocale();
  if (approval.state === "none-required") {
    return compact ? null : <span className="artifact-approval artifact-approval-none">{t("no signers required")}</span>;
  }
  if (approval.state === "approved") {
    return (
      <span className="artifact-approval artifact-approval-approved" title={t("Fully approved: every required signer signed the current version")}>
        ✓ {t(compact ? "approved" : "fully approved")}
      </span>
    );
  }
  const label = t("{signed}/{required} signed", { signed: approval.signedCurrent.length, required: approval.requiredSigners.length });
  return (
    <span
      className={`artifact-approval ${approval.state === "unsigned" ? "artifact-approval-unsigned" : "artifact-approval-partial"}`}
      title={t("Required signers: {signers}", { signers: approval.requiredSigners.join(", ") })}
    >
      {approval.state === "unsigned" && !compact ? t("unsigned") : label}
    </span>
  );
}

export function ArtifactApprovedMark(): JSX.Element {
  useLocale();
  return (
    <span className="artifact-approved-mark" title={t("Fully approved")}>
      <ChecksIcon aria-hidden />
    </span>
  );
}
