import type { JSX } from 'preact';

interface SafetyGlyphProps {
  seed: string;
  size?: number;
}

/**
 * Deterministic symmetric 5x5 visual identicon glyph derived from `glyphSeed`.
 */
export function SafetyGlyph({ seed, size = 56 }: SafetyGlyphProps): JSX.Element {
  const bytes = seedToBytes(seed);
  const cells: Array<{ x: number; y: number; active: boolean }> = [];

  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      const bitIndex = y * 3 + x;
      const byte = bytes[bitIndex % bytes.length];
      const active = ((byte >> (bitIndex % 8)) & 1) === 1;
      cells.push({ x, y, active });
      if (x < 2) {
        cells.push({ x: 4 - x, y, active });
      }
    }
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 50 50"
      role="img"
      aria-label="Channel safety glyph"
      style={{
        border: '1px solid var(--border-strong)',
        background: 'var(--bg-base)',
        borderRadius: '3px',
        flexShrink: 0,
      }}
    >
      {cells.map((c) =>
        c.active ? (
          <rect
            key={`${c.x}-${c.y}`}
            x={c.x * 10 + 1.5}
            y={c.y * 10 + 1.5}
            width="7"
            height="7"
            rx="1"
            fill="var(--accent)"
          />
        ) : (
          <rect
            key={`${c.x}-${c.y}`}
            x={c.x * 10 + 3.5}
            y={c.y * 10 + 3.5}
            width="3"
            height="3"
            fill="var(--border-subtle)"
          />
        ),
      )}
    </svg>
  );
}

function seedToBytes(seed: string): number[] {
  const clean = seed.trim();
  if (/^[0-9a-fA-F]{16,}$/.test(clean)) {
    const out: number[] = [];
    for (let i = 0; i < clean.length; i += 2) {
      out.push(parseInt(clean.slice(i, i + 2), 16));
    }
    return out;
  }
  const enc = new TextEncoder().encode(clean || 'sec9-default-seed');
  return Array.from(enc);
}
