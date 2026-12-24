import { SlidersHorizontalIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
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
  const hidden = view.hiddenFields;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" data-testid="tasks-board-view"><SlidersHorizontalIcon aria-hidden="true" />View</Button>
      </PopoverTrigger>
      <BoardMenuContent title="View" className="w-80" onReset={isDefaultView(view) ? undefined : () => changeView(DEFAULT_VIEW)}>
        <div className="tasks-board-view-layout">
          <div className="tasks-board-view-row">
            <span>Order by</span>
            <AppSelect size="sm" className="w-40 justify-between" ariaLabel="Order by" placeholder="Order by" testId="tasks-board-order"
              value={view.order} options={ORDER_OPTIONS} onValueChange={(order) => changeView({ order: order as BoardOrder })} />
          </div>
          <div className="tasks-board-view-row">
            <span>Card density</span>
            <SettingsFilterTabs label="Card density" testId="tasks-board-density"
              tabs={[{ key: "standard", label: "Standard" }, { key: "compact", label: "Compact" }]}
              selected={view.compact ? "compact" : "standard"} onSelect={(density) => changeView({ compact: density === "compact" })} />
          </div>
          <div className="tasks-board-view-row">
            <label htmlFor="tasks-board-empty-columns">Empty columns</label>
            <Switch id="tasks-board-empty-columns" checked={view.showEmpty} onChange={(event) => changeView({ showEmpty: event.target.checked })} />
          </div>
        </div>
        <fieldset className="tasks-board-view-checks">
          <legend>On cards</legend>
          {CARD_PROPERTY_IDS.map((id) => (
            <MenuCheck key={id} label={CARD_PROPERTIES[id]} checked={view.show[id]} onChange={(on) => changeView({ show: { ...view.show, [id]: on } })} />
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
