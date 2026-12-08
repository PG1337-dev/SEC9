import type { JSX } from 'preact';

interface FlowerProps {
  size?: number;
  active?: boolean;
  pending?: boolean;
}

/**
 * Geometric 8-segment ICQ-inspired SEC9 status flower (14x14px default).
 */
export function Sec9Flower({ size = 14, active = true, pending = false }: FlowerProps): JSX.Element {
  const petalColor = pending
    ? 'var(--status-pending)'
    : active
      ? 'var(--accent)'
      : 'var(--text-muted)';

  const angles = [0, 45, 90, 135, 180, 225, 270, 315];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {angles.map((deg) => (
        <ellipse
          key={deg}
          cx="8"
          cy="3.3"
          rx="1.25"
          ry="2.55"
          fill={petalColor}
          transform={`rotate(${deg} 8 8)`}
        />
      ))}
      <circle cx="8" cy="8" r="2.2" fill="var(--bg-base)" stroke={petalColor} stroke-width="0.9" />
    </svg>
  );
}

export function SpeakerIcon({ muted }: { muted: boolean }): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 6H5.5L9 3V13L5.5 10H2.5V6Z"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linejoin="round"
      />
      {muted ? (
        <path
          d="M11.2 5.8L14.2 10.2M14.2 5.8L11.2 10.2"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
        />
      ) : (
        <path
          d="M11.3 5.5C12.2 6.3 12.6 7.1 12.6 8C12.6 8.9 12.2 9.7 11.3 10.5M13.2 4C14.4 5.1 15 6.4 15 8C15 9.6 14.4 10.9 13.2 12"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linecap="round"
        />
      )}
    </svg>
  );
}

export function GearIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="2.5" stroke="currentColor" stroke-width="1.4" />
      <path
        d="M8 1.6V3.1M8 12.9V14.4M1.6 8H3.1M12.9 8H14.4M3.4 3.4L4.5 4.5M11.5 11.5L12.6 12.6M12.6 3.4L11.5 4.5M4.5 11.5L3.4 12.6"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
      />
    </svg>
  );
}

export function LockIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="3.2"
        y="7.2"
        width="9.6"
        height="6.8"
        rx="1.2"
        stroke="currentColor"
        stroke-width="1.4"
      />
      <path
        d="M5.3 7.2V5.1C5.3 3.6 6.5 2.4 8 2.4C9.5 2.4 10.7 3.6 10.7 5.1V7.2"
        stroke="currentColor"
        stroke-width="1.4"
      />
    </svg>
  );
}

export function ShieldIcon(): JSX.Element {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.5L13.5 3.8V8.1C13.5 11.3 11.1 13.7 8 14.7C4.9 13.7 2.5 11.3 2.5 8.1V3.8L8 1.5Z"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linejoin="round"
      />
    </svg>
  );
}
