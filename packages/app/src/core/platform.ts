/**
 * Platform adapter isolating runtime-specific APIs between
 * Chrome Extension MV3 (`apps/extension`) and Web PWA (`apps/pwa`).
 */

export type PlatformKind = 'extension' | 'pwa';

export type PwaInstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface PlatformAdapter {
  kind: PlatformKind;
  getVersion(): string;
  setUnreadBadge(count: number): void;
  clearUnreadBadge(): void;
  isIosNonStandalone(): boolean;
  isStandalone?: () => boolean;
  requestPersistentStorage(): void;
  canInstallPwa?: () => boolean;
  promptInstallPwa?: () => Promise<PwaInstallOutcome>;
  onInstallAvailabilityChange?: (listener: () => void) => () => void;
}

const DEFAULT_ADAPTER: PlatformAdapter = {
  kind: 'pwa',
  getVersion: () => '0.3.1',
  setUnreadBadge: () => {},
  clearUnreadBadge: () => {},
  isIosNonStandalone: () => false,
  isStandalone: () => false,
  requestPersistentStorage: () => {},
  canInstallPwa: () => false,
  promptInstallPwa: async () => 'unavailable',
  onInstallAvailabilityChange: () => () => {},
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
