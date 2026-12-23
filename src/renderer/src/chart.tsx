import { useLayoutEffect, useRef, useState } from 'react';

export interface Point { date: string; value: number }

function niceMax(v: number) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 3, 4, 6, 8, 10].map((m) => m * p).find((m) => m >= v)!;
}
const label = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** One measure over time: a line, a light fill, and a value for the day under the pointer. */
export function TrendChart({ name, points, format, height: H = 210 }: { name: string; points: Point[]; format: (n: number) => string; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [at, setAt] = useState<number | null>(null);
  useLayoutEffect(() => {
    const o = new ResizeObserver(([e]) => setW(e.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);

  const L = 46, R = 14, T = 14, B = 26;
  const low = Math.min(0, ...points.map((p) => p.value));
  const max = niceMax(Math.max(...points.map((p) => p.value), 1));
  const min = low < 0 ? -niceMax(-low) : 0;
  const x = (i: number) => L + (points.length > 1 ? (i / (points.length - 1)) * (w - L - R) : 0);
  const y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  const marks = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  const shown = at === null ? null : points[at];

  const move = (px: number) => setAt(Math.max(0, Math.min(points.length - 1, Math.round(((px - L) / (w - L - R)) * (points.length - 1)))));
  return (
    <div className="chart" ref={box}>
      <svg width={w} height={H} role="img" tabIndex={0} aria-label={`${name}, last ${points.length} days. Latest: ${format(points[points.length - 1].value)}. Use the arrow keys for each day.`}
        onPointerMove={(e) => move(e.clientX - e.currentTarget.getBoundingClientRect().left)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (d) { e.preventDefault(); setAt((a) => Math.max(0, Math.min(points.length - 1, (a ?? points.length - 1) + (a === null ? 0 : d)))); } }}>
        {[min, (min + max) / 2, max].map((v) => <g key={v}><line className="grid" x1={L} x2={w - R} y1={y(v)} y2={y(v)} /><text className="tick" x={L - 8} y={y(v) + 4} textAnchor="end">{format(v)}</text></g>)}
        <path className="area" d={`${line}L${x(points.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} />
        <path className="line" key={name} d={line} pathLength="1" />
        {marks.map((i, n) => <text key={n} className="tick" x={x(i)} y={H - 6} textAnchor={n === 0 ? 'start' : n === 2 ? 'end' : 'middle'}>{label(points[i].date)}</text>)}
        {at !== null && <line className="cross" x1={x(at)} x2={x(at)} y1={T} y2={H - B} />}
        <circle className="dot" cx={x(at ?? points.length - 1)} cy={y((shown ?? points[points.length - 1]).value)} r="5" />
      </svg>
      {shown && <div className="tip" style={{ left: Math.min(Math.max(x(at!), 60), w - 60) }} role="status"><b>{format(shown.value)}</b><span>{label(shown.date)}</span></div>}
    </div>
  );
}
