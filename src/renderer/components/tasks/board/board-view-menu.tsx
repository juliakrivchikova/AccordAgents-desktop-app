import { SlidersHorizontalIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import { AppSelect } from "../../primitives";
import { SettingsFilterTabs } from "../../settings/settings-filter-tabs";
import { BoardMenuContent, MenuCheck } from "./board-menu-parts";
import { BOARD_ORDERS, CARD_PROPERTIES, CARD_PROPERTY_IDS, DEFAULT_VIEW, isDefaultView, type BoardOrder, type BoardViewState } from "./board-view";

const ORDER_OPTIONS = Object.entries(BOARD_ORDERS).map(([value, label]) => ({ value, label }));

export interface BoardViewMenuProps extends BoardViewState {
  /** The fields some project shows on cards, by key and name. */
  fields: ReadonlyMap<string, string>;
}

/** View: how the board looks on this computer, applied at once and remembered. */
export const BoardViewMenu = ({ view, changeView, fields }: BoardViewMenuProps): JSX.Element => {
  useLocale();
  const hidden = view.hiddenFields;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" data-testid="tasks-board-view"><SlidersHorizontalIcon aria-hidden="true" />{t("View")}</Button>
      </PopoverTrigger>
      <BoardMenuContent title={t("View")} className="w-80" onReset={isDefaultView(view) ? undefined : () => changeView(DEFAULT_VIEW)}>
        <div className="tasks-board-view-layout">
          <div className="tasks-board-view-row">
            <span>{t("Order by")}</span>
            <AppSelect size="sm" className="w-40 justify-between" ariaLabel={t("Order by")} placeholder={t("Order by")} testId="tasks-board-order"
              value={view.order} options={ORDER_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} onValueChange={(order) => changeView({ order: order as BoardOrder })} />
          </div>
          <div className="tasks-board-view-row">
            <span>{t("Card density")}</span>
            <SettingsFilterTabs label={t("Card density")} testId="tasks-board-density"
              tabs={[{ key: "standard", label: t("Standard") }, { key: "compact", label: tc("density", "Compact") }]}
              selected={view.compact ? "compact" : "standard"} onSelect={(density) => changeView({ compact: density === "compact" })} />
          </div>
          <div className="tasks-board-view-row">
            <label htmlFor="tasks-board-empty-columns">{t("Empty columns")}</label>
            <Switch id="tasks-board-empty-columns" checked={view.showEmpty} onChange={(event) => changeView({ showEmpty: event.target.checked })} />
          </div>
        </div>
        <fieldset className="tasks-board-view-checks">
          <legend>{t("On cards")}</legend>
          {CARD_PROPERTY_IDS.map((id) => (
            <MenuCheck key={id} label={tc("task", CARD_PROPERTIES[id])} checked={view.show[id]} onChange={(on) => changeView({ show: { ...view.show, [id]: on } })} />
          ))}
          {[...fields].map(([key, name]) => (
            <MenuCheck key={key} label={name} checked={!hidden.includes(key)}
              onChange={(on) => changeView({ hiddenFields: on ? hidden.filter((field) => field !== key) : [...hidden, key] })} />
          ))}
        </fieldset>
      </BoardMenuContent>
    </Popover>
  );
};
