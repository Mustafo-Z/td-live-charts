// Pointer, wheel, touch and keyboard input, turned into core actions. No chart
// logic lives here: every handler ends in one core call.
//
// Mouse: move = crosshair, drag = pan, wheel = zoom at the cursor (shift or a
// sideways wheel = pan), double click = open the candle (X-ray) or close the
// open one, click on the "Latest" button = back to the newest candle.
// Touch: one finger = pan, two = pinch zoom and pan, long press then drag =
// crosshair, double tap = double click.
// Keys (chart focused): left/right pan, up/down or +/- zoom, End = live edge,
// 1-6 = timeframe, Escape = close the opened candle, then hide the crosshair.
import type { ChartCore } from '../core/chart.ts';
import { TIMEFRAMES } from '../core/types.ts';
import type { Disposables } from './disposables.ts';

const LONG_PRESS_MS = 350;
const TAP_SLOP = 6; // px a finger may move and still count as holding still
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_SLOP = 28; // px between the two taps

export function attachInput(canvas: HTMLCanvasElement, core: ChartCore, d: Disposables): void {
  const pointers = new Map<number, { x: number; y: number }>();
  let moved = 0; // px travelled by the first pointer since it went down
  let inspecting = false; // touch: a long press turned the drag into a crosshair
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pinchDist = 0;
  let pinchMid = 0;
  let lastTap = { t: -Infinity, x: 0, y: 0 };
  let lastDoubleTap = -Infinity;
  let lastPress = -Infinity; // when a click last hit the "Latest" button

  const at = (e: PointerEvent | WheelEvent | MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const cancelPress = () => {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
  };
  d.add(cancelPress);

  const startPinch = () => {
    const [a, b] = [...pointers.values()];
    pinchDist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    pinchMid = (a.x + b.x) / 2;
  };

  d.listen(canvas, 'pointerdown', (e: PointerEvent) => {
    const p = at(e);
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      moved = 0;
      inspecting = false;
      cancelPress();
      if (e.pointerType !== 'mouse') {
        core.clearCrosshair();
        pressTimer = setTimeout(() => {
          pressTimer = null;
          inspecting = true;
          core.setCrosshair(p.x, p.y);
        }, LONG_PRESS_MS);
      }
    } else if (pointers.size === 2) {
      cancelPress();
      inspecting = false;
      core.clearCrosshair();
      startPinch();
    }
  });

  d.listen(canvas, 'pointermove', (e: PointerEvent) => {
    const p = at(e);
    const prev = pointers.get(e.pointerId);
    if (!prev) {
      if (e.pointerType === 'mouse') {
        core.setCrosshair(p.x, p.y); // hover
        canvas.style.cursor = core.overButton(p.x, p.y) ? 'pointer' : '';
      }
      return;
    }
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = (a.x + b.x) / 2;
      core.panBy(mid - pinchMid);
      core.zoomBy(dist / pinchDist, mid);
      pinchDist = dist;
      pinchMid = mid;
      return;
    }
    if (pointers.size !== 1) return;
    moved += Math.abs(p.x - prev.x) + Math.abs(p.y - prev.y);
    if (inspecting) {
      core.setCrosshair(p.x, p.y);
      return;
    }
    if (moved > TAP_SLOP) cancelPress();
    core.panBy(p.x - prev.x);
    if (e.pointerType === 'mouse') core.setCrosshair(p.x, p.y);
  });

  const up = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    cancelPress();
    if (pointers.size === 1) moved = TAP_SLOP + 1; // the finger left over from a pinch pans, never taps
    if (pointers.size === 0 && !inspecting && moved <= TAP_SLOP && e.type === 'pointerup') {
      const p = at(e);
      if (core.press(p.x, p.y)) {
        lastPress = e.timeStamp;
        lastTap.t = -Infinity;
        canvas.style.cursor = '';
        return;
      }
    }
    if (pointers.size === 0 && e.pointerType !== 'mouse' && !inspecting && moved <= TAP_SLOP) {
      const p = at(e);
      if (e.timeStamp - lastTap.t < DOUBLE_TAP_MS && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < DOUBLE_TAP_SLOP) {
        lastTap.t = -Infinity;
        lastDoubleTap = e.timeStamp;
        core.activate(p.x);
        return;
      }
      lastTap = { t: e.timeStamp, x: p.x, y: p.y };
      core.setCrosshair(p.x, p.y); // tap: show the candle under the finger
    }
  };
  d.listen(canvas, 'pointerup', up);
  d.listen(canvas, 'pointercancel', up);
  d.listen(canvas, 'pointerleave', (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && !pointers.size) core.clearCrosshair();
  });

  d.listen(canvas, 'wheel', (e: WheelEvent) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1; // lines -> px
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) core.panBy(-(e.shiftKey && !dx ? dy : dx));
    else core.zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), at(e).x); // ctrl = trackpad pinch
  }, { passive: false });

  d.listen(canvas, 'dblclick', (e: MouseEvent) => {
    // Some browsers also send dblclick for a double tap that was already handled above.
    if (e.timeStamp - lastDoubleTap < 600) return;
    if (e.timeStamp - lastPress < 600) return; // the second click of a double click on the button
    core.activate(at(e).x);
  });

  d.listen(canvas, 'keydown', (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const { width, following } = core.getState();
    const step = Math.max(40, width / 8);
    const anchor = following ? undefined : width / 2; // on the live edge, zoom keeps the newest candle in place
    const timeframes = Object.keys(TIMEFRAMES);
    if (e.key === 'ArrowLeft') core.panBy(step);
    else if (e.key === 'ArrowRight') core.panBy(-step);
    else if (e.key === 'ArrowUp' || e.key === '+' || e.key === '=') core.zoomBy(1.25, anchor);
    else if (e.key === 'ArrowDown' || e.key === '-') core.zoomBy(0.8, anchor);
    else if (e.key === 'End' || e.key === 'Home') core.scrollToLive();
    else if (e.key === 'Escape') core.dismiss();
    else if (e.key >= '1' && e.key <= String(timeframes.length)) core.setTimeframe(timeframes[Number(e.key) - 1]);
    else return;
    e.preventDefault();
  });
}
