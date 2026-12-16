import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface Props { children: ReactNode }
interface State { failed: boolean }

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("DreamLine render error", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="boot" role="alert">
        <div className="panel" style={{ maxWidth: 440, textAlign: "center" }}>
          <AlertTriangle aria-hidden />
          <h1>DreamLine could not load</h1>
          <p className="muted">Your server data was not removed. Reload the app and try again.</p>
          <button className="btn primary" onClick={() => window.location.reload()}>
            <RefreshCw size={16} /> Reload
          </button>
        </div>
      </main>
    );
  }
}
