/**
 * The map window: the map is dragged to move it (a mouse or a finger) and zoomed with the wheel, a pinch or its
 * buttons; a click that ends a drag does nothing. Where it was moved and how far zoomed stay across redraws (a
 * popup opening redraws the window); it comes back to the player when it shows another area or the player has
 * moved, at the same zoom. It opens with the player in the middle.
 */
let mapView: { key: string; x: number; y: number; k: number } | undefined;
const ZOOM: [number, number] = [0.4, 3];
export function setupMap(el: HTMLElement) {
  const box = el.querySelector<HTMLElement>('[data-plan]'), layer = box?.querySelector<HTMLElement>('.hy-plan-in');
  if (!box || !layer) return;
  const key = `${box.dataset.view ?? ''}|${box.dataset.cx ?? ''},${box.dataset.cy ?? ''}`;
  const W = layer.offsetWidth, H = layer.offsetHeight;
  let { x, y, k } = mapView ?? { x: 0, y: 0, k: 1 };
  // at least a corner of the map stays in view
  const apply = () => {
    const bw = box.clientWidth, bh = box.clientHeight;
    k = Math.max(ZOOM[0], Math.min(ZOOM[1], k));
    x = Math.max(60 - W * k, Math.min(bw - 60, x));
    y = Math.max(60 - H * k, Math.min(bh - 60, y));
    layer.style.transform = `translate(${x}px,${y}px) scale(${k})`;
    layer.style.setProperty('--k', String(k));
    mapView = { key, x, y, k };
  };
  const centre = () => {
    const bw = box.clientWidth, bh = box.clientHeight;
    const cx = box.dataset.cx ? Number(box.dataset.cx) : W / 2, cy = box.dataset.cy ? Number(box.dataset.cy) : H / 2;
    x = W * k <= bw ? (bw - W * k) / 2 : bw / 2 - cx * k;
    y = H * k <= bh ? (bh - H * k) / 2 : bh / 2 - cy * k;
  };
  if (mapView?.key !== key) centre();
  apply();
  // an open popup is brought whole into view (below the area and floor buttons)
  const pop = layer.querySelector<HTMLElement>('.hy-pop');
  if (pop) {
    const b = box.getBoundingClientRect(), r = pop.getBoundingClientRect(), m = 8;
    const top = b.top + (el.querySelector('.hy-mapbar') ? 44 : m);
    let dx = 0, dy = 0;
    if (r.bottom > b.bottom - m) dy = b.bottom - m - r.bottom;
    if (r.top + dy < top) dy = top - r.top;
    if (r.right > b.right - m - 36) dx = b.right - m - 36 - r.right;
    if (r.left + dx < b.left + m) dx = b.left + m - r.left;
    if (dx || dy) { x += dx; y += dy; apply(); }
  }
  // while it moves the map is one picture slid and scaled; when it stops it is drawn again at its new size, sharp
  let rest: ReturnType<typeof setTimeout> | undefined;
  const moving = () => {
    box.classList.add('moving');
    clearTimeout(rest);
    rest = setTimeout(() => { if (!pts.size) box.classList.remove('moving'); }, 180);
  };
  const zoomAt = (px: number, py: number, f: number) => {
    const nk = Math.max(ZOOM[0], Math.min(ZOOM[1], k * f));
    x = px - ((px - x) * nk) / k;
    y = py - ((py - y) * nk) / k;
    k = nk;
    apply();
  };
  box.addEventListener('wheel', ev => {
    if ((ev.target as Element).closest('.hy-pop')) return;
    ev.preventDefault();
    const r = box.getBoundingClientRect();
    moving();
    zoomAt(ev.clientX - r.left, ev.clientY - r.top, Math.exp(-ev.deltaY * 0.0015));
  }, { passive: false });
  // one pointer drags, two pinch; how far it has moved since the first went down tells a drag from a click
  const pts = new Map<number, [number, number]>();
  let moved = 0, last: { x: number; y: number; d: number } | undefined;
  const mid = () => {
    const v = [...pts.values()];
    return { x: v.reduce((a, p) => a + p[0], 0) / v.length, y: v.reduce((a, p) => a + p[1], 0) / v.length, d: v.length > 1 ? Math.hypot(v[0][0] - v[1][0], v[0][1] - v[1][1]) : 0 };
  };
  box.addEventListener('pointerdown', ev => {
    if (ev.button > 0 || (ev.target as Element).closest('.hy-pop')) return;
    if (!pts.size) moved = 0;
    pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
    last = mid();
  });
  box.addEventListener('pointermove', ev => {
    if (!pts.has(ev.pointerId) || !last) return;
    pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
    const now = mid(), r = box.getBoundingClientRect();
    moved += Math.abs(now.x - last.x) + Math.abs(now.y - last.y) + Math.abs(now.d - last.d);
    if (moved > 5 && !box.hasPointerCapture(ev.pointerId)) { box.setPointerCapture(ev.pointerId); box.classList.add('dragging', 'moving'); }
    x += now.x - last.x;
    y += now.y - last.y;
    if (now.d && last.d) zoomAt(now.x - r.left, now.y - r.top, now.d / last.d);
    else apply();
    last = now;
  });
  const up = (ev: PointerEvent) => {
    pts.delete(ev.pointerId);
    last = pts.size ? mid() : undefined;
    if (!pts.size) box.classList.remove('dragging', 'moving');
  };
  box.addEventListener('pointerup', up);
  box.addEventListener('pointercancel', up);
  box.addEventListener('click', ev => { if (moved > 5) { ev.stopPropagation(); ev.preventDefault(); moved = 0; } }, true);
  el.querySelectorAll<HTMLElement>('[data-zoom]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.zoom === 'home') { k = 1; centre(); apply(); } else zoomAt(box.clientWidth / 2, box.clientHeight / 2, b.dataset.zoom === 'in' ? 1.3 : 1 / 1.3);
  }));
}
