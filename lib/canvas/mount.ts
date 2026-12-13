// The only DOM code: a canvas in the container, sized to it, repainted on the
// next animation frame after the core says something changed, and idle otherwise.
import type { ChartCore } from '../core/chart.ts';
import { Disposables } from './disposables.ts';
import { attachInput } from './input.ts';
import { paint } from './paint.ts';

export interface Mounted {
  invalidate(): void;
  resize(width?: number, height?: number): void;
  disposables: Disposables;
}

export function mount(container: HTMLElement, core: ChartCore, font: string): Mounted {
  const d = new Disposables();
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;user-select:none;-webkit-user-select:none;outline:none';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Price chart. Arrow keys pan and zoom, End returns to the newest candle.');
  container.appendChild(canvas);
  d.add(() => canvas.remove());
  const ctx = canvas.getContext('2d', { alpha: false })!;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let frame = 0; // pending requestAnimationFrame id, 0 when idle

  const draw = () => {
    frame = 0;
    if (width < 1 || height < 1) return;
    paint(ctx, core.buildScene(width, height), dpr, font);
  };
  const invalidate = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  d.add(() => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  });

  // With no arguments the chart fills its container; with them it takes a fixed size.
  const resize = (w?: number, h?: number) => {
    if (w !== undefined && h !== undefined) {
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const box = canvas.getBoundingClientRect();
    const nextDpr = window.devicePixelRatio || 1;
    if (box.width === width && box.height === height && nextDpr === dpr) return;
    width = box.width;
    height = box.height;
    dpr = nextDpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    core.resize(width, height);
    invalidate();
  };

  const observer = new ResizeObserver(() => resize());
  observer.observe(canvas);
  d.add(() => observer.disconnect());
  d.listen(window, 'resize', () => resize()); // also fires when devicePixelRatio changes (browser zoom)
  resize();
  attachInput(canvas, core, d);

  return { invalidate, resize, disposables: d };
}
