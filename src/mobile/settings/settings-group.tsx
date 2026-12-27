import type { ReactNode } from "react";
import { Rows } from "../kit/row";

export const SettingsGroup = ({ label, children }: { label: string; children: ReactNode }): JSX.Element => (
  <section className="grid gap-2">
    <h2 className="text-label text-ui-text-2">{label}</h2>
    <Rows label={label}>{children}</Rows>
  </section>
);
