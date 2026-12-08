/**
 * Platform adapter isolating runtime-specific APIs between
 * Chrome Extension MV3 (`apps/extension`) and Web PWA (`apps/pwa`).
 */

export type PlatformKind = 'extension' | 'pwa';

export interface PlatformAdapter {
  kind: PlatformKind;
  getVersion(): string;
  setUnreadBadge(count: number): void;
  clearUnreadBadge(): void;
  isIosNonStandalone(): boolean;
  requestPersistentStorage(): void;
}

const DEFAULT_ADAPTER: PlatformAdapter = {
  kind: 'pwa',
  getVersion: () => '0.3.0',
  setUnreadBadge: () => {},
  clearUnreadBadge: () => {},
  isIosNonStandalone: () => false,
  requestPersistentStorage: () => {},
};

let activeAdapter: PlatformAdapter = DEFAULT_ADAPTER;

export function setPlatformAdapter(adapter: PlatformAdapter): void {
  activeAdapter = adapter;
}

export function getPlatform(): PlatformAdapter {
  return activeAdapter;
}

export function getExtensionVersion(): string {
  return activeAdapter.getVersion();
}

export function setUnreadBadge(count: number): void {
  activeAdapter.setUnreadBadge(count);
}

export function clearUnreadBadge(): void {
  activeAdapter.clearUnreadBadge();
}
