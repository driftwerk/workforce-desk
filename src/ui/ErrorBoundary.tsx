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
  /** Shown instead of the error, for a part with nothing to show. */
  fallback?: ReactNode;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`${this.props.name} hit an error:`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    const { whole, name, fallback, children } = this.props;
    if (!error) return children;
    if (fallback !== undefined) return fallback;
    return (
      <div className={whole ? "panel-error panel-error-whole" : "panel-error"} role="alert">
        <b>{whole ? "Desk hit an error" : `The ${name} panel hit an error`}</b>
        <pre>{error.message}</pre>
        <div className="panel-error-actions">
          {whole && (
            <button type="button" className="btn" autoFocus onClick={() => window.location.reload()}>
              Reload
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </div>
    );
  }
}
