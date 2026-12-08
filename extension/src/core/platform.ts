/**
 * Thin platform adapter isolating Chrome Extension MV3 APIs.
 * Keeps UI & core store portable and testable outside Chrome.
 */

const FALLBACK_VERSION = '0.2.2';
const BADGE_BG_COLOR = '#5CE1E6';

export function getExtensionVersion(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
      return chrome.runtime.getManifest().version || FALLBACK_VERSION;
    }
  } catch {
    // Running outside extension runtime (tests / web preview)
  }
  return FALLBACK_VERSION;
}

/**
 * Updates Chrome toolbar unread badge count.
 * Never sets aliases or message previews in `setTitle()`.
 */
export function setUnreadBadge(count: number): void {
  try {
    if (typeof chrome === 'undefined' || !chrome.action?.setBadgeText) {
      return;
    }
    const text = count > 0 ? (count > 99 ? '99+' : String(count)) : '';
    void chrome.action.setBadgeText({ text });
    if (count > 0 && chrome.action.setBadgeBackgroundColor) {
      void chrome.action.setBadgeBackgroundColor({ color: BADGE_BG_COLOR });
    }
  } catch {
    // Ignore in non-extension contexts
  }
}

export function clearUnreadBadge(): void {
  try {
    if (typeof chrome !== 'undefined' && chrome.action?.setBadgeText) {
      void chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore in non-extension contexts
  }
}
