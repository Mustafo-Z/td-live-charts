// Paints a scene on a 2D canvas. Coordinates arrive in CSS pixels and are
// rounded to device pixels here, so 1 px lines stay crisp at any devicePixelRatio.
import type { Scene } from '../core/scene.ts';

export function paint(ctx: CanvasRenderingContext2D, scene: Scene, dpr: number, font: string): void {
  const px = (v: number) => Math.round(v * dpr);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.textBaseline = 'middle';
  for (let i = 0; i < scene.count; i++) {
    const c = scene.commands[i];
    if (c.kind === 'rect') {
      const x = px(c.x);
      const y = px(c.y);
      ctx.fillStyle = c.color;
      ctx.fillRect(x, y, Math.max(1, px(c.x + c.w) - x), Math.max(1, px(c.y + c.h) - y));
    } else if (c.kind === 'line') {
      // Horizontal and vertical lines are filled rects: no half-pixel blur.
      const t = Math.max(1, px(c.width));
      ctx.fillStyle = c.color;
      if (c.dash) {
        const dash = Math.max(1, px(c.dash));
        if (c.y === c.y2) for (let x = px(c.x); x < px(c.x2); x += dash * 2) ctx.fillRect(x, px(c.y), dash, t);
        else for (let y = px(c.y); y < px(c.y2); y += dash * 2) ctx.fillRect(px(c.x), y, t, dash);
      } else if (c.y === c.y2) {
        ctx.fillRect(px(c.x), px(c.y), px(c.x2) - px(c.x), t);
      } else {
        ctx.fillRect(px(c.x), px(c.y), t, px(c.y2) - px(c.y));
      }
    } else if (c.kind === 'text') {
      ctx.fillStyle = c.color;
      ctx.font = `${c.bold ? '600 ' : ''}${px(c.size)}px ${font}`;
      ctx.textAlign = c.align;
      ctx.fillText(c.text, px(c.x), px(c.y));
    } else {
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.width * dpr;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let pen = false;
      for (let j = 0; j < c.n; j += 2) {
        const x = c.points[j];
        if (x !== x) pen = false; // NaN breaks the line
        else if (pen) ctx.lineTo(x * dpr, c.points[j + 1] * dpr);
        else {
          ctx.moveTo(x * dpr, c.points[j + 1] * dpr);
          pen = true;
        }
      }
      ctx.stroke();
    }
  }
}
