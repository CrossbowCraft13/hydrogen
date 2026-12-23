const SIZE = { avatar: [800, 800], banner: [2560, 1440] } as const;

/** Draws any picture to the exact size YouTube wants, cropping the edges evenly. */
export async function fit(kind: 'avatar' | 'banner', src: string): Promise<string> {
  const img = new Image();
  img.src = src;
  await img.decode().catch(() => { throw new Error('That picture could not be opened.'); });
  const [w, h] = SIZE[kind];
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const s = Math.max(w / img.width, h / img.height);
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (w - img.width * s) / 2, (h - img.height * s) / 2, img.width * s, img.height * s);
  return kind === 'avatar' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92);
}

/** As an image, an SVG cannot run scripts or load anything. The size is set so it stays sharp. */
export function fromSvg(kind: 'avatar' | 'banner', svg: string): Promise<string> {
  const named = /<svg[^>]*\sxmlns=/.test(svg) ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  const doc = new DOMParser().parseFromString(named, 'image/svg+xml');
  const el = doc.documentElement;
  if (el.nodeName !== 'svg') return Promise.reject(new Error('The drawing could not be read.'));
  el.setAttribute('width', String(SIZE[kind][0]));
  el.setAttribute('height', String(SIZE[kind][1]));
  return fit(kind, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(el))}`);
}

export const readFile = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('That file could not be read.')); r.readAsDataURL(f); });
