import type { ReactNode } from "react";

/** A settings row: title, a muted line or a red one, and one action. The red
 *  line is the row's standing state, so it is not announced as an alert. */
export function Row(props: {
  title: ReactNode;
  desc?: ReactNode;
  error?: ReactNode;
  action?: { label: string; onClick: () => void; disabled?: boolean; testId?: string; ariaLabel?: string };
  testId?: string;
  /** More under its lines (a log that opens). */
  extra?: ReactNode;
}): JSX.Element {
  return (
    <div className="gen-row" data-testid={props.testId}>
      <div className="gen-row-text">
        <div className="gen-row-title">{props.title}</div>
        {props.desc ? <div className="gen-row-desc">{props.desc}</div> : null}
        {props.error ? <div className="gen-row-error">{props.error}</div> : null}
        {props.extra}
      </div>
      {props.action ? (
        <div className="gen-actions">
          <button type="button" className="gen-pill" data-testid={props.action.testId} disabled={props.action.disabled} aria-label={props.action.ariaLabel} onClick={props.action.onClick}>
            <span className="gen-pill-label">{props.action.label}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** A section of a settings page: a title, when it has one, over one card. */
export function Card(props: { title?: string; testId?: string; children: ReactNode }): JSX.Element {
  return (
    <section className="gen-section">
      {props.title ? <h2 className="gen-section-title gen-section-title-solo">{props.title}</h2> : null}
      <div className="gen-card" data-testid={props.testId}>{props.children}</div>
    </section>
  );
}

/** A machine's state in bold, with its specs beside it when they are known. */
export function Summary(props: { state: ReactNode; stateTestId: string; specs?: ReactNode; specsTestId?: string }): JSX.Element {
  return (
    <div className="gen-aws-summary">
      <div className="gen-aws-summary-main"><strong className="gen-aws-state" data-testid={props.stateTestId}>{props.state}</strong></div>
      {props.specs ? <div className="gen-aws-specs" data-testid={props.specsTestId}>{props.specs}</div> : null}
    </div>
  );
}
