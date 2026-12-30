import { useTabSlide } from "@/components/ui/use-tab-slide";
import { useLocale } from "@/renderer/lib/i18n";

/** The Settings filter strip (Environment, Memory, Machines): a few tabs in
 *  one track, the chosen one raised. */
export function SettingsFilterTabs<T extends string>(props: {
  label: string;
  /** Labels as they are shown: the caller translates them. */
  tabs: ReadonlyArray<{ key: T; label: string }>;
  selected: T;
  onSelect: (key: T) => void;
  testId: string;
}): JSX.Element {
  useLocale();
  const track = useTabSlide<HTMLDivElement>(props.selected);
  return (
    <div ref={track} className="roles-filter-tabs" aria-label={props.label}>
      {props.tabs.map((tab) => (
        <button
          type="button"
          className={`roles-filter-tab ${props.selected === tab.key ? "is-selected" : ""}`}
          data-testid={`${props.testId}-${tab.key}`}
          aria-pressed={props.selected === tab.key}
          onClick={() => props.onSelect(tab.key)}
          key={tab.key}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
