import { useEffect, useId, useRef, type ChangeEvent, type CSSProperties, type KeyboardEvent } from "react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { optionGroups } from "./machine-page-input";
import type { ShownPicker } from "./use-machine-page";

interface PagePickerFieldProps {
  picker: ShownPicker;
  onPick: (value: string) => void;
  /** With the key pressed after its window closed: it is the page's. */
  onClose: (key?: globalThis.KeyboardEvent) => void;
}

/** A page's list, calendar or palette, as this computer shows its own: an
 *  unseen field over the page's, already open. Not the app's Select: it is the
 *  page's control, and opens as on any page. */
export const PagePickerField = ({ picker, onPick, onClose }: PagePickerFieldProps): JSX.Element => {
  useLocale();
  const fieldRef = useRef<HTMLSelectElement & HTMLInputElement>(null);
  useEffect(() => {
    const field = fieldRef.current!;
    field.focus({ preventScroll: true });
    try {
      field.showPicker();
    } catch (error) {
      console.error("A page's list did not open.", error);
      onClose();
    }
    // Once for each field the page opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picker.id]);

  const listId = useId();
  const { kind, drawn, scale } = picker;
  const style: CSSProperties = { left: drawn.x, top: drawn.y, width: drawn.width, height: drawn.height, fontSize: picker.fontSize * scale, direction: picker.rtl ? "rtl" : "ltr" };
  const common = {
    ref: fieldRef,
    className: "pointer-events-none absolute opacity-0",
    style,
    "aria-label": t("The page’s list"),
    onChange: (event: ChangeEvent<HTMLSelectElement & HTMLInputElement>): void => {
      onPick(event.target.value);
      // A time and a color are chosen in several steps.
      if (kind !== "time" && kind !== "datetime-local" && kind !== "color") onClose();
    },
    // Its window has the keyboard while it is open.
    onKeyDown: (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      onClose(event.nativeEvent);
    }
  };
  const options = picker.options ?? [];
  if (kind !== "select") return (
    <>
      <datalist id={listId}>{options.map(({ text, label }, at) => <option key={at} value={text} label={label} />)}</datalist>
      <input key={picker.id} type={kind} list={picker.options && listId} defaultValue={picker.value} min={picker.min} max={picker.max} step={picker.step} {...common} />
    </>
  );
  return (
    <select key={picker.id} defaultValue={options.findIndex(({ selected }) => selected)} {...common}>
      {optionGroups(options).map(({ label, options: group }, at) => {
        const items = group.map(({ text, index, disabled }) => <option key={index} value={index} disabled={disabled}>{text}</option>);
        return label === undefined ? items : <optgroup key={`group ${at}`} label={label}>{items}</optgroup>;
      })}
    </select>
  );
};
