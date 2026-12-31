import { CopyIcon, ListChecksIcon } from "@phosphor-icons/react";
import { t, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";

import { IconButton } from "../../primitives";
import type { UserSkillSummary } from "../../../../shared/types";
import { ProviderMark } from "./plugin-provider-mark";

export function SkillCatalog(props: {
  skills: UserSkillSummary[];
  loading: boolean;
  onCopy: (label: string, text: string) => Promise<void>;
  showProviderMarks: boolean;
}): JSX.Element {
  useLocale();
  const grouped = groupSkills(props.skills);
  if (!props.loading && props.skills.length === 0) {
    return (
      <div className="plugins-empty-state" data-testid="skills-empty-state">
        {t("No skills match this view.")}
      </div>
    );
  }
  return (
    <div className="plugins-catalog" data-testid="skills-catalog">
      {grouped.map((group) => (
        <section className="plugins-catalog-section" data-testid={`skills-${group.id}-section`} key={group.id}>
          <div className="plugins-catalog-heading">
            <h2>{t(group.title)}</h2>
            <span>{group.skills.length}</span>
          </div>
          <div className="plugins-card-grid plugins-skill-list">
            {group.skills.map((skill) => (
              <SkillCard
                skill={skill}
                onCopy={props.onCopy}
                showProviderMarks={props.showProviderMarks}
                key={skill.skillId}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function SkillCard(props: {
  skill: UserSkillSummary;
  onCopy: (label: string, text: string) => Promise<void>;
  showProviderMarks: boolean;
}): JSX.Element {
  useLocale();
  return (
    <article className="plugins-card" data-testid="skill-card">
      <div className="plugins-card-main">
        <span className="plugins-card-icon"><ListChecksIcon size={18} aria-hidden /></span>
        <div className="plugins-card-copy">
          <div className="plugins-card-title-row">
            <h2>{props.skill.displayName}</h2>
          </div>
          {props.showProviderMarks && (
            <div className="plugins-skill-provider-row">
              {props.skill.providerKinds.map((providerKind) => (
                <ProviderMark providerKind={providerKind} key={providerKind} />
              ))}
            </div>
          )}
          <p>{props.skill.description ?? (props.skill.statusMessage ? tMessage(props.skill.statusMessage) : t("User skill"))}</p>
          <div className="plugins-skill-meta">
            <span>{t(skillScopeLabel(props.skill))}</span>
            <span>{t(props.skill.capabilityState === "invocable" ? "Usable from /" : "Discovery only")}</span>
          </div>
        </div>
      </div>
      <div className="plugins-row-actions">
        <IconButton icon={CopyIcon} label={t("Copy /{trigger}", { trigger: props.skill.frontmatterName })} tooltip={t("Copy")}
          onClick={() => void props.onCopy(props.skill.displayName, `/${props.skill.frontmatterName}`)} />
      </div>
    </article>
  );
}

function groupSkills(skills: UserSkillSummary[]): Array<{ id: "project" | "personal"; title: AppText; skills: UserSkillSummary[] }> {
  const projectSkills = skills.filter((skill) => skill.scopeKinds.includes("repo"));
  const personalSkills = skills.filter((skill) => !skill.scopeKinds.includes("repo"));
  return [
    { id: "project" as const, title: "Project skills" as const, skills: projectSkills },
    { id: "personal" as const, title: "Personal skills" as const, skills: personalSkills }
  ].filter((group) => group.skills.length > 0);
}

function skillScopeLabel(skill: UserSkillSummary): AppText {
  return skill.scopeKinds.includes("repo") ? "Project skill" : "Personal skill";
}
