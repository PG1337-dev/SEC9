/**
 * Procedural Web Audio API "Uh-Oh!" synth inspired by classic ICQ.
 * Zero external audio assets. Never plays when muted or vault is locked.
 */

interface AudioContextCtor {
  new (): AudioContext;
}

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

let sharedCtx: AudioContext | null = null;

function ensureAudioContext(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new Ctor();
    }
    if (sharedCtx.state === 'suspended') {
      void sharedCtx.resume();
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

export interface PlayOptions {
  enabled: boolean;
  vaultUnlocked: boolean;
  force?: boolean;
}

/**
 * Plays a two-syllable formant-like "uh-oh!" chime (~280ms total).
 * Returns true if audio was scheduled, false if suppressed or unavailable.
 */
export function playUhOh(options: PlayOptions): boolean {
  if (!options.force) {
    if (!options.enabled || !options.vaultUnlocked) {
      return false;
    }
  }

  const ctx = ensureAudioContext();
  if (!ctx) return false;

  try {
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.14, now);
    master.connect(ctx.destination);

    // Syllable 1: "Uh" (short rising tone ~520Hz -> 620Hz)
    scheduleSyllable(ctx, master, {
      start: now,
      duration: 0.11,
      freqStart: 510,
      freqEnd: 635,
      filterFreq: 1350,
    });

    // Syllable 2: "Oh!" (brighter falling tone ~740Hz -> 430Hz)
    scheduleSyllable(ctx, master, {
      start: now + 0.135,
      duration: 0.16,
      freqStart: 760,
      freqEnd: 440,
      filterFreq: 1150,
    });

    return true;
  } catch {
    return false;
  }
}

function scheduleSyllable(
  ctx: AudioContext,
  destination: AudioNode,
  cfg: {
    start: number;
    duration: number;
    freqStart: number;
    freqEnd: number;
    filterFreq: number;
  },
): void {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = 'triangle';
  osc.frequency.setValueAtTime(cfg.freqStart, cfg.start);
  osc.frequency.exponentialRampToValueAtTime(
    Math.max(80, cfg.freqEnd),
    cfg.start + cfg.duration,
  );

  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(cfg.filterFreq, cfg.start);
  filter.Q.setValueAtTime(2.4, cfg.start);

  gain.gain.setValueAtTime(0.001, cfg.start);
  gain.gain.linearRampToValueAtTime(1.0, cfg.start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.001, cfg.start + cfg.duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(destination);

  osc.start(cfg.start);
  osc.stop(cfg.start + cfg.duration + 0.01);
}

export function resetAudioContextForTesting(): void {
  sharedCtx = null;
}
