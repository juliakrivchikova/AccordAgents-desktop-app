import { useI18n, type AppLanguage } from "../../lib/i18n";
import { AppSelect } from "../primitives";

export const LanguageSettingsRow = (): JSX.Element => {
  const { language, setLanguage, t } = useI18n();
  const options: Array<{ value: AppLanguage; label: string }> = [
    { value: "system", label: t("System") },
    { value: "en", label: "English" },
    { value: "zh-CN", label: "简体中文" },
    { value: "zh-TW", label: "繁體中文" }
  ];

  return (
    <>
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Language")}</div>
          <div className="gen-row-desc">
            {t("Display language for menus, settings, and workspace controls. Follow your operating system or choose a language.")}
          </div>
        </div>
        <AppSelect
          size="sm"
          placeholder=""
          ariaLabel={t("Language")}
          value={language}
          options={options}
          testId="app-language-select"
          onValueChange={(value) => void setLanguage(value as AppLanguage)}
        />
      </div>
      <div className="gen-card-divider" />
    </>
  );
};
