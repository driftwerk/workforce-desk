import { Component, type ReactNode } from "react";
import { Button } from "./ui";

/** Around the app: a screen that failed says so, and can be opened again. */
export class Failed extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="screen plain">
        <div className="bottom" />
        <h1>Something went wrong here</h1>
        <p className="muted lead">Nothing on your computer changed. Messages still to be sent are kept.</p>
        <Button kind="main" onPress={() => location.reload()}>
          Open Desk again
        </Button>
      </main>
    );
  }
}
