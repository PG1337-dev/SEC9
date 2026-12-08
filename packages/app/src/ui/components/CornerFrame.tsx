import type { ComponentChildren, JSX } from 'preact';

interface CornerFrameProps {
  children: ComponentChildren;
  className?: string;
}

export function CornerFrame({ children, className = '' }: CornerFrameProps): JSX.Element {
  return (
    <div class={`corner-frame ${className}`.trim()}>
      <span class="corner-mark corner-tl" aria-hidden="true">┌</span>
      <span class="corner-mark corner-tr" aria-hidden="true">┐</span>
      <span class="corner-mark corner-bl" aria-hidden="true">└</span>
      <span class="corner-mark corner-br" aria-hidden="true">┘</span>
      {children}
    </div>
  );
}
