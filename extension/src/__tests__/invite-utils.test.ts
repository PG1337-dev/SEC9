import { describe, expect, it } from 'vitest';
import {
  buildInviteWebLink,
  deriveMailboxIdHex,
  extractInviteToken,
  formatCompactInvite,
  formatRatchetCount,
  formatRemainingTtl,
  formatSafetyGroups,
  parseInviteToken,
  validateRelayUrl,
} from '../core/invite-utils';

describe('invite-utils', () => {
  it('validates well-formed s9:// base64url tokens', () => {
    const token = `s9://${'7xK9abcDEF_-1234'.repeat(120)}f2A1`;
    const res = parseInviteToken(`  ${token}  `);
    expect(res.valid).toBe(true);
    expect(res.parsed?.raw).toBe(token);
    expect(res.parsed?.byteLength).toBeGreaterThan(1000);
  });

  it('rejects invalid prefix, short tokens, and illegal characters', () => {
    expect(parseInviteToken('').valid).toBe(false);
    expect(parseInviteToken('https://example.com').valid).toBe(false);
    expect(parseInviteToken('s9://short').valid).toBe(false);
    expect(parseInviteToken(`s9://${'A'.repeat(40)}!@#`).valid).toBe(false);
  });

  it('formats invite tokens compactly with head, tail, and KB size', () => {
    const token = `s9://7xK9${'a'.repeat(1800)}f2A1`;
    const compact = formatCompactInvite(token);
    expect(compact).toMatch(/^s9:\/\/7xK9…f2A1 · \d+\.\d KB$/);
  });

  it('formats remaining TTL and expires cleanly', () => {
    expect(formatRemainingTtl(1000 + 125_000, 1000)).toBe('02:05');
    expect(formatRemainingTtl(1000, 1000)).toBe('EXPIRED');
    expect(formatRemainingTtl(500, 1000)).toBe('EXPIRED');
  });

  it('formats 60-digit safety number into 12 groups of 5 digits', () => {
    const groups = formatSafetyGroups('0123456789'.repeat(6));
    expect(groups).toHaveLength(12);
    expect(groups[0]).toBe('01234');
    expect(groups[1]).toBe('56789');
  });

  it('derives SHA-256 mailbox_id from 32-byte read_cap hex', async () => {
    const zeroCap = '00'.repeat(32);
    const mailbox = await deriveMailboxIdHex(zeroCap);
    // SHA-256 of 32 zero bytes
    expect(mailbox).toBe(
      '66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925',
    );
  });

  it('formats ratchet counter with 3-digit zero padding', () => {
    expect(formatRatchetCount(0)).toBe('#000');
    expect(formatRatchetCount(42)).toBe('#042');
    expect(formatRatchetCount(1024)).toBe('#1024');
  });

  it('validates relay URLs (allows wss:// and local ws://, rejects remote ws://)', () => {
    expect(validateRelayUrl('wss://relay.sec9.org/ws').valid).toBe(true);
    expect(validateRelayUrl('ws://localhost:8080/ws').valid).toBe(true);
    expect(validateRelayUrl('ws://127.0.0.1:8080/ws').valid).toBe(true);

    expect(validateRelayUrl('ws://relay.sec9.org/ws').valid).toBe(false);
    expect(validateRelayUrl('http://localhost:8080/ws').valid).toBe(false);
    expect(validateRelayUrl('').valid).toBe(false);
    expect(validateRelayUrl('not-a-url').valid).toBe(false);
  });

  it('builds shareable web link with token strictly in URL fragment', () => {
    const token = `s9://${'AbCdEf0123_-'.repeat(6)}`;
    expect(buildInviteWebLink(`  ${token}  `)).toBe(
      `https://pg1337-dev.github.io/SEC9/#${token}`,
    );
  });

  it('extracts s9:// token from raw input or web link and rejects javascript: / garbage', () => {
    const token = `s9://${'7xK9abcDEF_-1234'.repeat(4)}`;
    const webLink = `https://pg1337-dev.github.io/SEC9/#${token}`;

    expect(extractInviteToken(`  ${token}  `)).toBe(token);
    expect(extractInviteToken(webLink)).toBe(token);
    expect(parseInviteToken(extractInviteToken(webLink)).valid).toBe(true);

    // Rejects javascript: URI even if it contains #s9://
    const jsAttack = `javascript:alert(1)#${token}`;
    expect(extractInviteToken(jsAttack)).toBe(jsAttack);
    expect(parseInviteToken(extractInviteToken(jsAttack)).valid).toBe(false);

    // Rejects arbitrary garbage
    expect(parseInviteToken(extractInviteToken('not-a-valid-invite')).valid).toBe(false);
    expect(parseInviteToken(extractInviteToken('https://pg1337-dev.github.io/SEC9/')).valid).toBe(
      false,
    );
  });
});
