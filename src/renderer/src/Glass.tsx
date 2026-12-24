import { useEffect, useRef } from 'react';

/** What becomes glass that bends the light. styles.css makes it see-through. */
const PANES = '.panel, .popover, .sheet, .top';
/** How far in from the edge the glass is curved, and how far it moves what is behind it at most. */
const CURVE = 26, SHIFT = 34;

/** The curve of a pane as a picture: red says how far to look sideways, green how far up or down. Half the size is enough. */
function curveOf(w: number, h: number, radius: number): string {
  const W = Math.max(2, Math.round(w / 2)), H = Math.max(2, Math.round(h / 2));
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const g = c.getContext('2d')!;
  const image = g.createImageData(W, H);
  const depth = Math.min(CURVE, h / 3, w / 3);
  const r = Math.min(Math.max(radius, 1), w / 2, h / 2);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const px = (x + .5) * w / W - w / 2, py = (y + .5) * h / H - h / 2;
    const qx = Math.abs(px) - w / 2 + r, qy = Math.abs(py) - h / 2 + r;
    const corner = qx > 0 && qy > 0, far = corner ? Math.hypot(qx, qy) : Math.max(qx, qy);
    const near = Math.max(0, Math.min(1, 1 + (far - r) / depth));
    const pull = near * near;
    const nx = corner ? qx / far : qx > qy ? 1 : 0, ny = corner ? qy / far : qx > qy ? 0 : 1;
    image.data[i] = 128 - Math.sign(px) * nx * pull * 127;
    image.data[i + 1] = 128 - Math.sign(py) * ny * pull * 127;
    image.data[i + 2] = 128;
    image.data[i + 3] = 255;
  }
  g.putImageData(image, 0, 0);
  return c.toDataURL();
}

const NS = 'http://www.w3.org/2000/svg';
const make = (name: string, values: Record<string, string | number>) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(values)) e.setAttribute(k, String(v)); return e; };

/** Gives every pane a filter of its own size, and a new one when the size has settled. Until then it is plain frosted glass. */
export function Glass() {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const filters = new Map<string, { id: string; el: Element; users: Set<HTMLElement> }>();
    const panes = new Map<HTMLElement, { key: string; wait: ReturnType<typeof setTimeout> | undefined }>();
    let n = 0;
    const release = (el: HTMLElement) => {
      const p = panes.get(el)!;
      const f = filters.get(p.key);
      f?.users.delete(el);
      if (f && !f.users.size) { f.el.remove(); filters.delete(p.key); }
      p.key = '';
      el.style.removeProperty('--bend');
    };
    const fit = (el: HTMLElement, key: string, w: number, h: number, radius: number) => {
      let f = filters.get(key);
      if (!f) {
        const id = `bend-${++n}`, href = curveOf(w, h, radius);
        const area = { x: 0, y: 0, width: w, height: h };
        const filter = make('filter', { id, ...area, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
        filter.append(make('feImage', { href, ...area, preserveAspectRatio: 'none', result: 'curve' }), make('feDisplacementMap', { in: 'SourceGraphic', in2: 'curve', scale: SHIFT * 2, xChannelSelector: 'R', yChannelSelector: 'G' }));
        f = { id, el: filter, users: new Set() };
        filters.set(key, f);
        svg.current?.append(filter);
      }
      f.users.add(el);
      panes.get(el)!.key = key;
      el.style.setProperty('--bend', `url(#${f.id})`);
    };
    const sizes = new ResizeObserver((list) => {
      for (const { target } of list) {
        const el = target as HTMLElement, p = panes.get(el);
        if (!p) continue;
        const w = el.offsetWidth, h = el.offsetHeight, radius = Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0), key = `${w}x${h}x${radius}`;
        if (key === p.key) continue;
        const first = !p.key && !p.wait;
        clearTimeout(p.wait);
        if (p.key) release(el);
        if (w < 40 || h < 24) { p.wait = undefined; continue; }
        p.wait = setTimeout(() => { p.wait = undefined; if (panes.has(el)) fit(el, key, w, h, radius); }, first ? 0 : 160);
      }
    });
    const look = () => {
      for (const el of [...panes.keys()]) if (!el.isConnected) { clearTimeout(panes.get(el)!.wait); release(el); sizes.unobserve(el); panes.delete(el); }
      for (const el of document.querySelectorAll<HTMLElement>(PANES)) if (!panes.has(el)) { panes.set(el, { key: '', wait: undefined }); sizes.observe(el, { box: 'border-box' }); }
    };
    const changes = new MutationObserver(look);
    changes.observe(document.getElementById('root')!, { childList: true, subtree: true });
    look();
    return () => { changes.disconnect(); sizes.disconnect(); for (const [el, p] of panes) { clearTimeout(p.wait); release(el); } };
  }, []);
  return <svg className="defs" ref={svg} aria-hidden="true" />;
}
