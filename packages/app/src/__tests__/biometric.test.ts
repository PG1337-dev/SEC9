import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  authenticateBiometricPrf,
  enrollBiometricPrf,
  isBiometricPrfSupported,
} from '../core/biometric';
import { setPlatformAdapter, type PlatformAdapter } from '../core/platform';

function makePlatform(kind: 'pwa' | 'extension'): PlatformAdapter {
  return {
    kind,
    getVersion: () => '0.3.1',
    setUnreadBadge: () => {},
    clearUnreadBadge: () => {},
    isIosNonStandalone: () => false,
    requestPersistentStorage: () => {},
  };
}

describe('biometric WebAuthn PRF adapter', () => {
  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;
  const originalPKC = (globalThis as Record<string, unknown>).PublicKeyCredential;

  afterEach(() => {
    setPlatformAdapter(makePlatform('pwa'));
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'PublicKeyCredential', {
      value: originalPKC,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  function mockWebAuthn(
    createFn: ReturnType<typeof vi.fn>,
    getFn: ReturnType<typeof vi.fn>,
  ): void {
    Object.defineProperty(globalThis, 'window', {
      value: {
        isSecureContext: true,
        location: { hostname: 'chat.sec9.app' },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'PublicKeyCredential', {
      value: function PublicKeyCredential() {},
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        credentials: {
          create: createFn,
          get: getFn,
        },
      },
      configurable: true,
      writable: true,
    });
  }

  it('reports unsupported on extension platform', () => {
    mockWebAuthn(vi.fn(), vi.fn());
    setPlatformAdapter(makePlatform('extension'));
    expect(isBiometricPrfSupported()).toBe(false);

    setPlatformAdapter(makePlatform('pwa'));
    expect(isBiometricPrfSupported()).toBe(true);
  });

  it('enrolls with 1-prompt WebAuthn L3 PRF output and zeroes prfSecret in finally', async () => {
    setPlatformAdapter(makePlatform('pwa'));
    const rawId = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
    const prfSecret = new Uint8Array(32).fill(0xab);

    const createFn = vi.fn().mockResolvedValue({
      rawId,
      getClientExtensionResults: () => ({
        prf: { enabled: true, results: { first: prfSecret.buffer } },
      }),
    });
    const getFn = vi.fn();
    mockWebAuthn(createFn, getFn);

    let capturedSecretRef: Uint8Array | null = null;
    const meta = await enrollBiometricPrf((secret, salt, credIdB64) => {
      capturedSecretRef = secret;
      expect(secret.length).toBe(32);
      expect(secret[0]).toBe(0xab);
      expect(salt.length).toBe(32);
      expect(credIdB64.length).toBeGreaterThan(0);
      return 'wrapped_blob_b64';
    });

    expect(getFn).not.toHaveBeenCalled();
    expect(meta.wrappedVaultKeyB64).toBe('wrapped_blob_b64');
    // Verify JS Uint8Array was zeroed immediately after wrapVaultKey returned
    expect(capturedSecretRef).not.toBeNull();
    expect(Array.from(capturedSecretRef!).every((b) => b === 0)).toBe(true);
  });

  it('falls back to credentials.get when create returns prf.enabled without results.first', async () => {
    setPlatformAdapter(makePlatform('pwa'));
    const rawId = new Uint8Array([9, 8, 7, 6]).buffer;
    const prfSecret = new Uint8Array(32).fill(0x42);

    const createFn = vi.fn().mockResolvedValue({
      rawId,
      getClientExtensionResults: () => ({ prf: { enabled: true } }),
    });
    const getFn = vi.fn().mockResolvedValue({
      rawId,
      getClientExtensionResults: () => ({
        prf: { results: { first: prfSecret.buffer } },
      }),
    });
    mockWebAuthn(createFn, getFn);

    const meta = await enrollBiometricPrf((secret) => {
      expect(secret[0]).toBe(0x42);
      return 'wrapped_fallback_b64';
    });

    expect(createFn).toHaveBeenCalledTimes(1);
    expect(getFn).toHaveBeenCalledTimes(1);
    expect(meta.wrappedVaultKeyB64).toBe('wrapped_fallback_b64');
  });

  it('rejects authenticators without PRF support', async () => {
    setPlatformAdapter(makePlatform('pwa'));
    const createFn = vi.fn().mockResolvedValue({
      rawId: new Uint8Array([1, 2]).buffer,
      getClientExtensionResults: () => ({ prf: { enabled: false } }),
    });
    mockWebAuthn(createFn, vi.fn());

    await expect(enrollBiometricPrf(() => 'x')).rejects.toThrow(/PRF/);
  });

  it('authenticates with PRF and zeroes prfSecret even if unlock throws', async () => {
    setPlatformAdapter(makePlatform('pwa'));
    const prfSecret = new Uint8Array(32).fill(0x77);
    const getFn = vi.fn().mockResolvedValue({
      getClientExtensionResults: () => ({
        prf: { results: { first: prfSecret.buffer } },
      }),
    });
    mockWebAuthn(vi.fn(), getFn);

    let capturedRef: Uint8Array | null = null;
    await expect(
      authenticateBiometricPrf(
        {
          credentialIdB64: btoa('cred'),
          prfSaltB64: btoa('0123456789abcdef0123456789abcdef'),
          wrappedVaultKeyB64: 'wrapped_b64',
          enabledAt: Date.now(),
        },
        async (secret) => {
          capturedRef = secret;
          expect(secret[0]).toBe(0x77);
          throw new Error('AeadError');
        },
      ),
    ).rejects.toThrow('AeadError');

    expect(capturedRef).not.toBeNull();
    expect(Array.from(capturedRef!).every((b) => b === 0)).toBe(true);
  });
});
