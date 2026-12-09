import { render } from 'preact';
import {
  App,
  appStore,
  extractInviteToken,
  setPlatformAdapter,
  type PlatformAdapter,
  type PwaInstallOutcome,
} from '@sec9/app';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<() => void>();

function notifyInstallListeners(): void {
  for (const fn of installListeners) {
    fn();
  }
}

window.addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  deferredInstallPrompt = ev as BeforeInstallPromptEvent;
  notifyInstallListeners();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  notifyInstallListeners();
});

type BadgingNavigator = Navigator & {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
  standalone?: boolean;
};

function detectStandalone(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const nav = navigator as BadgingNavigator;
  return (
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

function detectIosNonStandalone(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  return !detectStandalone();
}

const pwaPlatform: PlatformAdapter = {
  kind: 'pwa',
  getVersion: () => '0.3.1',
  setUnreadBadge(count: number): void {
    const nav = navigator as BadgingNavigator;
    if (count > 0) {
      const label = count > 99 ? '99+' : String(count);
      document.title = `(${label}) SEC9`;
      try {
        void nav.setAppBadge?.(count);
      } catch {
        // Badging API unsupported
      }
    } else {
      document.title = 'SEC9';
      try {
        void nav.clearAppBadge?.();
      } catch {
        // Badging API unsupported
      }
    }
  },
  clearUnreadBadge(): void {
    document.title = 'SEC9';
    try {
      void (navigator as BadgingNavigator).clearAppBadge?.();
    } catch {
      // Badging API unsupported
    }
  },
  isIosNonStandalone: detectIosNonStandalone,
  isStandalone: detectStandalone,
  requestPersistentStorage(): void {
    try {
      void navigator.storage?.persist?.();
    } catch {
      // StorageManager.persist unsupported
    }
  },
  canInstallPwa(): boolean {
    return deferredInstallPrompt !== null;
  },
  async promptInstallPwa(): Promise<PwaInstallOutcome> {
    if (!deferredInstallPrompt) return 'unavailable';
    const promptEv = deferredInstallPrompt;
    deferredInstallPrompt = null;
    notifyInstallListeners();
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      return choice.outcome;
    } catch {
      return 'dismissed';
    }
  },
  onInstallAvailabilityChange(listener: () => void): () => void {
    installListeners.add(listener);
    return () => {
      installListeners.delete(listener);
    };
  },
};

setPlatformAdapter(pwaPlatform);

function consumeHashInvite(): void {
  const hash = window.location.hash;
  if (!hash || !hash.startsWith('#s9://')) return;
  const token = extractInviteToken(hash.slice(1));
  // Immediately scrub invite token from URL bar & browser history
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (token) {
    appStore.setInitialInviteInput(token);
  }
}

consumeHashInvite();
window.addEventListener('hashchange', consumeHashInvite);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // SW registration may fail in private mode or non-HTTPS non-localhost
    });
  });
}

const root = document.getElementById('app');
if (root) {
  render(
    <div class="pwa-viewport">
      <App />
    </div>,
    root,
  );
}
