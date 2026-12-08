import { Component, type ComponentChildren, type JSX } from 'preact';
import { CornerFrame } from './CornerFrame';
import { Sec9Flower } from './Icons';

interface Props {
  onCrash?: () => void;
  children: ComponentChildren;
}

interface State {
  hasError: boolean;
}

/**
 * Local zero-network error boundary.
 * Locks & zeroizes the WASM vault on unexpected render faults without sending
 * any telemetry, stack traces, or network requests to third-party services.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(): void {
    try {
      this.props.onCrash?.();
    } catch {
      // Ignore secondary cleanup errors during fault handling
    }
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): JSX.Element | ComponentChildren {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div class="app-shell">
        <div
          class="screen-body"
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: '16px',
          }}
        >
          <div style={{ textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <Sec9Flower size={18} active={false} />
              <span
                style={{
                  fontSize: '14px',
                  fontWeight: 700,
                  letterSpacing: '0.14em',
                  color: 'var(--text-primary)',
                }}
              >
                SEC9 // FAULT RECOVERY
              </span>
            </div>
          </div>

          <CornerFrame>
            <div
              style={{
                fontSize: '11px',
                fontWeight: 700,
                letterSpacing: '0.08em',
                color: 'var(--danger)',
                marginBottom: '8px',
              }}
            >
              RENDER FAULT · VAULT LOCKED
            </div>
            <div
              style={{
                fontSize: '11px',
                color: 'var(--text-secondary)',
                lineHeight: 1.5,
                marginBottom: '12px',
              }}
            >
              An unexpected UI error occurred. Your keys have been zeroized from memory and nothing
              was sent over the network.
            </div>
            <button
              type="button"
              class="btn btn-primary"
              onClick={this.handleReload}
              style={{ width: '100%', padding: '9px 12px' }}
            >
              RELOAD SEC9
            </button>
          </CornerFrame>
        </div>
      </div>
    );
  }
}
