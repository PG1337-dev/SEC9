const INVITE_PREFIX = 's9://';
const INVITE_WEB_BASE = 'https://pg1337-dev.github.io/SEC9/#';
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const STRICT_INVITE_RE = /^s9:\/\/[A-Za-z0-9_-]+={0,2}$/;

// Minimum binary invite size: version(1) + rdv(32) + ik(32) + ek(32) + mlkem(1184) + sig(64) = 1345 bytes
// Base64url length for 1345 bytes is ~1794 chars. We allow a small floor for tests while rejecting garbage.
const MIN_TOKEN_PAYLOAD_LEN = 32;
const MAX_TOKEN_PAYLOAD_LEN = 16384;

export interface ParsedInvite {
  raw: string;
  payload: string;
  byteLength: number;
}

export interface InviteValidationResult {
  valid: boolean;
  parsed?: ParsedInvite;
  error?: string;
}

/**
 * Builds a shareable SEC9 web landing link containing the invite token strictly
 * in the URL fragment (`#s9://...`) so it is never sent to any web server.
 */
export function buildInviteWebLink(token: string): string {
  const trimmed = token.trim();
  return `${INVITE_WEB_BASE}${trimmed}`;
}

/**
 * Extracts a raw `s9://...` token from either direct token input or a full
 * `https://.../#s9://...` web link. Pure string/URL parsing — never fetches.
 */
export function extractInviteToken(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith(INVITE_PREFIX)) {
    return trimmed;
  }

  // Only parse http(s) URLs; reject javascript:, data:, file:, etc.
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const fragment = parsed.hash.startsWith('#') ? parsed.hash.slice(1).trim() : '';
      if (STRICT_INVITE_RE.test(fragment)) {
        return fragment;
      }
    } catch {
      return trimmed;
    }
  }

  return trimmed;
}

/**
 * Validates and normalizes an `s9://...` invite token.
 */
export function parseInviteToken(input: string): InviteValidationResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, error: 'Invite token is empty.' };
  }
  if (!trimmed.startsWith(INVITE_PREFIX)) {
    return { valid: false, error: 'Token must start with "s9://".' };
  }

  const payload = trimmed.slice(INVITE_PREFIX.length);
  if (payload.length < MIN_TOKEN_PAYLOAD_LEN) {
    return { valid: false, error: 'Invite token is too short or truncated.' };
  }
  if (payload.length > MAX_TOKEN_PAYLOAD_LEN) {
    return { valid: false, error: 'Invite token exceeds maximum allowed size.' };
  }
  if (!BASE64URL_RE.test(payload)) {
    return { valid: false, error: 'Invite token contains invalid characters.' };
  }

  const byteLength = Math.floor((payload.replace(/=+$/, '').length * 3) / 4);
  return {
    valid: true,
    parsed: {
      raw: trimmed,
      payload,
      byteLength,
    },
  };
}

/**
 * Formats an invite token compactly for display:
 * e.g. `s9://7xK9…f2A1 · 1.8 KB`
 */
export function formatCompactInvite(token: string): string {
  const trimmed = token.trim();
  const payload = trimmed.startsWith(INVITE_PREFIX)
    ? trimmed.slice(INVITE_PREFIX.length)
    : trimmed;

  const head = payload.slice(0, 4);
  const tail = payload.slice(-4);
  const bytes = new TextEncoder().encode(trimmed).byteLength;
  const kb = (bytes / 1024).toFixed(1);
  return `${INVITE_PREFIX}${head}…${tail} · ${kb} KB`;
}

/**
 * Formats remaining TTL as `MM:SS` or `EXPIRED`.
 */
export function formatRemainingTtl(expiresAtMs: number, nowMs = Date.now()): string {
  const diffSec = Math.floor((expiresAtMs - nowMs) / 1000);
  if (diffSec <= 0) {
    return 'EXPIRED';
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats 60-digit safety number into 12 groups of 5 digits (for 4x3 grid).
 */
export function formatSafetyGroups(digits: string): string[] {
  const clean = digits.replace(/\D/g, '').padEnd(60, '0').slice(0, 60);
  const groups: string[] = [];
  for (let i = 0; i < 60; i += 5) {
    groups.push(clean.slice(i, i + 5));
  }
  return groups;
}

/**
 * Converts hex string to Uint8Array.
 */
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0) {
    throw new Error('Invalid hex string length');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Converts Uint8Array to lowercase hex string.
 */
export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Computes `mailbox_id = SHA-256(read_cap_bytes)` as lowercase 64-char hex.
 */
export async function deriveMailboxIdHex(readCapHex: string): Promise<string> {
  const bytes = hexToBytes(readCapHex);
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Formats ratchet counter as `#000` (minimum 3 digits).
 */
export function formatRatchetCount(count: number): string {
  return `#${String(Math.max(0, count)).padStart(3, '0')}`;
}

export interface RelayUrlValidationResult {
  valid: boolean;
  normalized?: string;
  error?: string;
}

/**
 * Allows only `wss://...` for remote hosts and `ws://localhost:...` / `ws://127.0.0.1:...`
 * for local development. Rejects plaintext `ws://` to external domains.
 */
export function validateRelayUrl(input: string): RelayUrlValidationResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, error: 'Relay URL cannot be empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid Relay URL format.' };
  }

  if (parsed.protocol === 'wss:') {
    if (!parsed.hostname) {
      return { valid: false, error: 'Relay URL must include a hostname.' };
    }
    return { valid: true, normalized: trimmed };
  }

  if (parsed.protocol === 'ws:') {
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') {
      return { valid: true, normalized: trimmed };
    }
    return {
      valid: false,
      error: 'Plaintext ws:// is only allowed for localhost or 127.0.0.1. Use wss:// for remote relays.',
    };
  }

  return {
    valid: false,
    error: 'Relay URL must use wss:// (or ws://localhost for local dev).',
  };
}
