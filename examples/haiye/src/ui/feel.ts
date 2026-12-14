/**
 * Feeling for the carving in the dark (the 刻痕 window): a cover of black boards over the carved letters;
 * where the pointer runs, the cover wears away and the letters come up. What has been felt is kept for the
 * carving (and the loop) across redraws of the window, and reopening it.
 */
const felt = new Map<string, Array<[number, number]>>();
const BRUSH = 0.07;

/** The boards in the dark: near black wood with a faint grain. */
function cover(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.globalCompositeOperation = 'source-over';
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#0b0806');
  g.addColorStop(1, '#120d0a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(80,58,40,.16)';
  ctx.lineWidth = 1;
  for (let y = 4; y < h; y += 7 + ((y * 7) % 5)) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= w; x += 24) ctx.lineTo(x, y + Math.sin((x + y) / 37) * 1.6);
    ctx.stroke();
  }
}

function rub(ctx: CanvasRenderingContext2D, w: number, h: number, x: number, y: number) {
  const r = BRUSH * Math.max(w, h);
  ctx.globalCompositeOperation = 'destination-out';
  const g = ctx.createRadialGradient(x * w, y * h, 0, x * w, y * h, r);
  g.addColorStop(0, 'rgba(0,0,0,.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x * w, y * h, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Sets up the window's canvas after a draw: the cover, what was felt before, and the hand. */
export function setupFeel(el: HTMLElement) {
  const box = el.querySelector<HTMLElement>('.hy-feel'), canvas = el.querySelector<HTMLCanvasElement>('.hy-feelc');
  if (!box || !canvas) return;
  const key = box.dataset.feelKey ?? '';
  const strokes = felt.get(key) ?? [];
  felt.set(key, strokes);
  const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio || 1, w = box.clientWidth, h = box.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  cover(ctx, w, h);
  for (const [x, y] of strokes) rub(ctx, w, h, x, y);
  let last: [number, number] | undefined;
  const at = (ev: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [(ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height];
  };
  canvas.addEventListener('pointermove', ev => {
    const p = at(ev);
    // fill the gap since the last point, so a quick stroke leaves no holes
    const steps = last ? Math.max(1, Math.ceil(Math.hypot(p[0] - last[0], p[1] - last[1]) / (BRUSH / 3))) : 1;
    for (let i = 1; i <= steps; i++) {
      const q: [number, number] = last ? [last[0] + ((p[0] - last[0]) * i) / steps, last[1] + ((p[1] - last[1]) * i) / steps] : p;
      rub(ctx, w, h, q[0], q[1]);
      if (strokes.length < 6000) strokes.push(q);
    }
    last = p;
  });
  canvas.addEventListener('pointerleave', () => { last = undefined; });
  canvas.addEventListener('pointerdown', ev => { last = at(ev); canvas.setPointerCapture?.(ev.pointerId); });
  canvas.addEventListener('pointerup', () => { last = undefined; });
}
