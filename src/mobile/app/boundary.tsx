import { Component, type ReactNode } from "react";

interface BoundaryProps {
  children: ReactNode;
  /** What stands instead of the part that failed; `retry` draws it anew. */
  fallback: (retry: () => void) => ReactNode;
}

/** Keeps an error of one screen or sheet from taking the app down. A class: React has no hook for it. */
export class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError = (): { failed: boolean } => ({ failed: true });

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}
