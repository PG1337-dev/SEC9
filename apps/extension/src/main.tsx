import { render } from 'preact';
import { App, setPlatformAdapter, type PlatformAdapter } from '@sec9/app';

const BADGE_BG_COLOR = '#5CE1E6';

const extensionPlatform: PlatformAdapter = {
  kind: 'extension',
  getVersion(): string {
    try {
      return chrome.runtime?.getManifest?.().version || '0.3.0';
    } catch {
      return '0.3.0';
    }
  },
  setUnreadBadge(count: number): void {
    try {
      if (!chrome.action?.setBadgeText) return;
      const text = count > 0 ? (count > 99 ? '99+' : String(count)) : '';
      void chrome.action.setBadgeText({ text });
      if (count > 0 && chrome.action.setBadgeBackgroundColor) {
        void chrome.action.setBadgeBackgroundColor({ color: BADGE_BG_COLOR });
      }
    } catch {
      // Ignore outside extension context
    }
  },
  clearUnreadBadge(): void {
    try {
      void chrome.action?.setBadgeText?.({ text: '' });
    } catch {
      // Ignore outside extension context
    }
  },
  isIosNonStandalone: () => false,
  requestPersistentStorage: () => {},
};

setPlatformAdapter(extensionPlatform);

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}
