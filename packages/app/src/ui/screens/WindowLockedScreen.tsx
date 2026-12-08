import type { JSX } from 'preact';
import type { AppStore } from '../../core/store';
import { CornerFrame } from '../components/CornerFrame';
import { LockIcon } from '../components/Icons';

interface Props {
  store: AppStore;
}

export function WindowLockedScreen({ store }: Props): JSX.Element {
  return (
    <div
      class="screen-body"
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '20px',
      }}
    >
      <CornerFrame>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            color: 'var(--status-unverified)',
            fontWeight: 700,
            letterSpacing: '0.08em',
            marginBottom: '10px',
          }}
        >
          <LockIcon />
          <span>SESSION ACTIVE IN ANOTHER WINDOW</span>
        </div>
        <p
          style={{
            margin: '0 0 14px 0',
            color: 'var(--text-secondary)',
            fontSize: '11px',
          }}
        >
          SEC9 enforces single-writer vault access to protect Double Ratchet state from
          concurrent writes. Close the other SEC9 Side Panel window and retry.
        </p>
        <button
          type="button"
          class="btn btn-primary"
          style={{ width: '100%' }}
          onClick={() => void store.retryWindowLock()}
        >
          RETRY
        </button>
      </CornerFrame>
    </div>
  );
}
