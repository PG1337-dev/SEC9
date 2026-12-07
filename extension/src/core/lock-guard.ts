/**
 * Single-writer vault lock via Web Locks API (`navigator.locks`)
 * + 15-minute idle auto-lock timer + Cmd/Ctrl+Shift+L hotkey.
 */

export const VAULT_LOCK_NAME = 's9-vault';
export const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

export interface SingleWriterHandle {
  acquired: boolean;
  release: () => void;
}

/**
 * Attempts to acquire an exclusive non-blocking Web Lock (`s9-vault`).
 * If another Chrome window already holds the lock, returns `{ acquired: false }`.
 */
export async function acquireSingleWriterLock(): Promise<SingleWriterHandle> {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    return { acquired: true, release: () => {} };
  }

  return new Promise<SingleWriterHandle>((resolve) => {
    let releaseLock: (() => void) | null = null;
    const holdPromise = new Promise<void>((res) => {
      releaseLock = res;
    });

    void navigator.locks.request(
      VAULT_LOCK_NAME,
      { mode: 'exclusive', ifAvailable: true },
      async (lock) => {
        if (!lock) {
          resolve({ acquired: false, release: () => {} });
          return;
        }
        resolve({
          acquired: true,
          release: () => {
            releaseLock?.();
          },
        });
        await holdPromise;
      },
    );
  });
}

export interface ActivityLockController {
  start: () => void;
  stop: () => void;
  touch: () => void;
}

/**
 * Tracks user activity (pointer, keyboard, focus) and invokes `onLock` after
 * `idleTimeoutMs` (default 15 minutes) or immediately on `Cmd/Ctrl+Shift+L`.
 */
export function createActivityLockController(
  onLock: () => void,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
): ActivityLockController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

  const resetTimer = () => {
    if (!running) return;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      onLock();
    }, idleTimeoutMs);
  };

  const handleActivity = () => {
    resetTimer();
  };

  const handleKeyDown = (ev: KeyboardEvent) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === 'l') {
      ev.preventDefault();
      onLock();
      return;
    }
    resetTimer();
  };

  const events: Array<keyof WindowEventMap> = [
    'pointerdown',
    'pointermove',
    'wheel',
    'focus',
  ];

  return {
    start() {
      if (running || typeof window === 'undefined') return;
      running = true;
      for (const evt of events) {
        window.addEventListener(evt, handleActivity, { passive: true });
      }
      window.addEventListener('keydown', handleKeyDown);
      resetTimer();
    },
    stop() {
      running = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window === 'undefined') return;
      for (const evt of events) {
        window.removeEventListener(evt, handleActivity);
      }
      window.removeEventListener('keydown', handleKeyDown);
    },
    touch() {
      resetTimer();
    },
  };
}
