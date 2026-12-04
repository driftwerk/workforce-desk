import { Component, type ErrorInfo, type ReactNode } from "react";

interface State {
  error: Error | null;
}

interface Props {
  name: string;
  children: ReactNode;
  /** Around a whole window: it says Desk hit the error and offers a reload
   *  too, so a crash anywhere shows what happened instead of an empty
   *  window. */
  whole?: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Said in the log as well as on screen, with where it happened.
    console.error(`${this.props.name} hit an error:`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const { whole, name } = this.props;
    return (
      <div className={whole ? "panel-error panel-error-whole" : "panel-error"} role="alert">
        <b>{whole ? "Desk hit an error" : `The ${name} panel hit an error`}</b>
        <pre>{this.state.error.message}</pre>
        <div className="panel-error-actions">
          <button type="button" className="btn btn-ghost" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          {whole && (
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              Reload
            </button>
          )}
        </div>
      </div>
    );
  }
}
