import { getPlatform } from './platform';
import type { BiometricMeta } from './types';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bufferSourceToBytes(src: BufferSource): Uint8Array {
  if (src instanceof ArrayBuffer) {
    return new Uint8Array(src.slice(0));
  }
  return new Uint8Array(src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength));
}

function zeroBufferSource(src: BufferSource): void {
  try {
    if (src instanceof ArrayBuffer) {
      new Uint8Array(src).fill(0);
    } else {
      new Uint8Array(src.buffer, src.byteOffset, src.byteLength).fill(0);
    }
  } catch {
    // Ignore detached or read-only buffers
  }
}

function randomBytes(len: number): Uint8Array {
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  return buf;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Checks whether the current runtime can attempt WebAuthn PRF biometric unlock.
 * Enabled only on PWA secure origins (not chrome-extension://).
 */
export function isBiometricPrfSupported(): boolean {
  if (getPlatform().kind !== 'pwa') return false;
  if (typeof window === 'undefined' || !window.isSecureContext) return false;
  if (typeof PublicKeyCredential === 'undefined') return false;
  if (typeof navigator === 'undefined' || typeof navigator.credentials?.create !== 'function') {
    return false;
  }
  return Boolean(window.location.hostname);
}

/**
 * Enrolls a platform passkey with WebAuthn PRF extension and wraps the currently
 * unlocked VaultKey inside WASM memory. Never exports VaultKey to JS.
 */
export async function enrollBiometricPrf(
  wrapVaultKey: (prfSecret: Uint8Array, prfSalt: Uint8Array, credentialIdB64: string) => string,
): Promise<BiometricMeta> {
  if (!isBiometricPrfSupported()) {
    throw new Error('Biometric unlock is not supported on this device or browser.');
  }

  const rpId = window.location.hostname;
  const prfSalt = randomBytes(32);
  const userId = randomBytes(16);
  const challenge = randomBytes(32);

  const createOptions: CredentialCreationOptions = {
    publicKey: {
      rp: { id: rpId, name: 'SEC9' },
      user: {
        id: toArrayBuffer(userId),
        name: 'sec9-local-vault',
        displayName: 'SEC9 Local Vault',
      },
      challenge: toArrayBuffer(challenge),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 }, // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60_000,
      attestation: 'none',
      extensions: {
        prf: { eval: { first: toArrayBuffer(prfSalt) } },
      } as AuthenticationExtensionsClientInputs,
    },
  };

  const cred = (await navigator.credentials.create(createOptions)) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error('Biometric enrollment was cancelled.');
  }

  const rawIdBytes = new Uint8Array(cred.rawId);
  const credentialIdB64 = bytesToBase64(rawIdBytes);
  const extResults = cred.getClientExtensionResults();
  const prf = extResults.prf;

  let prfFirst: BufferSource | undefined = prf?.results?.first;

  if (!prfFirst) {
    if (!prf?.enabled) {
      throw new Error(
        'This device authenticator does not support WebAuthn PRF key derivation. Use your master passphrase instead.',
      );
    }
    // WebAuthn L2 fallback: evaluate PRF via a single assertion right after creation
    const assertChallenge = randomBytes(32);
    const assertion = (await navigator.credentials.get({
      publicKey: {
        rpId,
        challenge: toArrayBuffer(assertChallenge),
        allowCredentials: [{ id: toArrayBuffer(rawIdBytes), type: 'public-key' }],
        userVerification: 'required',
        timeout: 60_000,
        extensions: {
          prf: { eval: { first: toArrayBuffer(prfSalt) } },
        } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;

    if (!assertion) {
      throw new Error('Biometric verification was cancelled.');
    }
    const assertExt = assertion.getClientExtensionResults();
    prfFirst = assertExt.prf?.results?.first;
  }

  if (!prfFirst) {
    throw new Error('Authenticator did not return a PRF secret.');
  }

  const prfSecretBytes = bufferSourceToBytes(prfFirst);
  try {
    const wrappedVaultKeyB64 = wrapVaultKey(prfSecretBytes, prfSalt, credentialIdB64);
    return {
      credentialIdB64,
      prfSaltB64: bytesToBase64(prfSalt),
      wrappedVaultKeyB64,
      enabledAt: Date.now(),
    };
  } finally {
    prfSecretBytes.fill(0);
    zeroBufferSource(prfFirst);
  }
}

/**
 * Evaluates WebAuthn PRF for an enrolled credential and hands the raw Uint8Array
 * directly to WASM to unwrap VaultKey, zeroing the JS buffer in finally.
 */
export async function authenticateBiometricPrf<T>(
  meta: BiometricMeta,
  unlockWithPrf: (
    prfSecret: Uint8Array,
    prfSalt: Uint8Array,
    credentialIdB64: string,
    wrappedVaultKeyB64: string,
  ) => Promise<T>,
): Promise<T> {
  if (!isBiometricPrfSupported()) {
    throw new Error('Biometric unlock is unavailable in this browser.');
  }

  const rpId = window.location.hostname;
  const credentialId = base64ToBytes(meta.credentialIdB64);
  const prfSalt = base64ToBytes(meta.prfSaltB64);
  const challenge = randomBytes(32);

  const assertion = (await navigator.credentials.get({
    publicKey: {
      rpId,
      challenge: toArrayBuffer(challenge),
      allowCredentials: [{ id: toArrayBuffer(credentialId), type: 'public-key' }],
      userVerification: 'required',
      timeout: 60_000,
      extensions: {
        prf: { eval: { first: toArrayBuffer(prfSalt) } },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error('Biometric unlock was cancelled.');
  }

  const extResults = assertion.getClientExtensionResults();
  const prfFirst = extResults.prf?.results?.first;
  if (!prfFirst) {
    throw new Error('Authenticator did not return a PRF secret. Unlock with your master passphrase.');
  }

  const prfSecretBytes = bufferSourceToBytes(prfFirst);
  try {
    return await unlockWithPrf(
      prfSecretBytes,
      prfSalt,
      meta.credentialIdB64,
      meta.wrappedVaultKeyB64,
    );
  } finally {
    prfSecretBytes.fill(0);
    zeroBufferSource(prfFirst);
  }
}
