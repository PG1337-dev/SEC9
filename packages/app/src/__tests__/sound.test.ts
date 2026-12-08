import { afterEach, describe, expect, it } from 'vitest';
import { playUhOh, resetAudioContextForTesting } from '../core/sound';

describe('sound (procedural ICQ synth)', () => {
  afterEach(() => {
    resetAudioContextForTesting();
  });

  it('does not throw when AudioContext is unavailable in Node/headless environment', () => {
    expect(() =>
      playUhOh({ enabled: true, vaultUnlocked: true }),
    ).not.toThrow();
    expect(playUhOh({ enabled: true, vaultUnlocked: true })).toBe(false);
  });

  it('suppresses playback when sound is disabled or vault is locked', () => {
    expect(playUhOh({ enabled: false, vaultUnlocked: true })).toBe(false);
    expect(playUhOh({ enabled: true, vaultUnlocked: false })).toBe(false);
    expect(playUhOh({ enabled: false, vaultUnlocked: false })).toBe(false);
  });
});
