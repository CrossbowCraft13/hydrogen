import { useEffect, useRef, type CSSProperties } from 'react';
import type { Background } from '../../shared/types';

/** Outlines on a 100 by 100 grid, with where they float, how big they are, and how they turn. */
const SHAPES: { d: string; x: number; y: number; size: number; turn: number; tone: number; time: number }[] = [
  { d: 'M50 8 92 86H8Z', x: 4, y: 12, size: 17, turn: -14, tone: 0, time: 23 },
  { d: 'M50 6a44 44 0 1 0 .01 0Z', x: 76, y: 4, size: 14, turn: 0, tone: 1, time: 29 },
  { d: 'M14 14H86V86H14Z', x: 88, y: 46, size: 11, turn: 24, tone: 2, time: 26 },
  { d: 'M50 5 89 27.5V72.5L50 95 11 72.5V27.5Z', x: 34, y: 74, size: 15, turn: 9, tone: 1, time: 31 },
  { d: 'M6 50C20 12 36 12 50 50S80 88 94 50', x: 50, y: 28, size: 16, turn: -8, tone: 2, time: 21 },
  { d: 'M50 10V90M10 50H90', x: 20, y: 52, size: 6, turn: 18, tone: 2, time: 19 },
  { d: 'M50 8 92 86H8Z', x: 66, y: 78, size: 9, turn: 160, tone: 0, time: 27 },
  { d: 'M50 6a44 44 0 1 0 .01 0Z', x: -4, y: 76, size: 18, turn: 0, tone: 0, time: 33 },
  { d: 'M10 30 50 70 90 30', x: 58, y: 8, size: 6, turn: -20, tone: 0, time: 24 },
];

const ATOMS = [{ x: 82, y: 18, size: 46, time: 38 }, { x: 8, y: 80, size: 58, time: 52 }, { x: 46, y: 44, size: 24, time: 27 }];

/** What is behind the page. It never takes clicks, and it stands still when Windows is set to show less motion. */
export function Backdrop({ kind }: { kind: Background }) {
  if (kind === 'plain') return null;
  return (
    <div className={`backdrop ${kind}`} aria-hidden="true">
      {(kind === 'shapes' || kind === 'neon') && SHAPES.map((s, i) => (
        <svg key={i} viewBox="-10 -10 120 120" data-tone={s.tone} style={{ left: `${s.x}%`, top: `${s.y}%`, width: `${s.size}cqmax`, '--turn': `${s.turn}deg`, animationDuration: `${s.time}s`, animationDelay: `${-i * 4}s` } as CSSProperties}>
          <path d={s.d} className="halo" /><path d={s.d} className="tube" /><path d={s.d} className="core" />
        </svg>
      ))}
      {(kind === 'aurora' || kind === 'glow') && [0, 1, 2].map((i) => <i key={i} data-tone={i} />)}
      {kind === 'orbits' && ATOMS.map((a, i) => (
        <svg key={i} viewBox="0 0 100 100" style={{ left: `${a.x}%`, top: `${a.y}%`, width: `${a.size}cqmax` }}>
          <circle cx="50" cy="50" r="3" className="seed" /><circle cx="50" cy="50" r="24" className="path" /><circle cx="50" cy="50" r="44" className="path" />
          <g style={{ animationDuration: `${a.time / 2}s` }}><circle cx="50" cy="26" r="1.7" className="seed" /></g>
          <g style={{ animationDuration: `${a.time}s`, animationDirection: 'reverse' }}><circle cx="50" cy="6" r="1.3" className="seed" /></g>
        </svg>
      ))}
      {kind === 'stars' && <Stars />}
    </div>
  );
}

export const lessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Drifting points, joined by a thread when they come close. */
function Stars() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    let w = 0, h = 0, frame = 0, last = 0;
    let points: { x: number; y: number; vx: number; vy: number; r: number }[] = [];
    const size = () => {
      const scale = Math.min(devicePixelRatio, 2);
      w = c.clientWidth; h = c.clientHeight;
      c.width = w * scale; c.height = h * scale;
      g.setTransform(scale, 0, 0, scale, 0, 0);
      const n = Math.max(12, Math.min(90, Math.round((w * h) / 16_000)));
      points = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * 11, vy: (Math.random() - .5) * 11, r: .8 + Math.random() * 1.4 }));
      draw(0);
    };
    const draw = (dt: number) => {
      const color = getComputedStyle(c).color;
      const reach = Math.min(130, Math.max(40, w / 7));
      g.clearRect(0, 0, w, h);
      g.fillStyle = g.strokeStyle = color;
      for (const p of points) {
        p.x = (p.x + p.vx * dt + w) % w; p.y = (p.y + p.vy * dt + h) % h;
        g.globalAlpha = .55; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 7); g.fill();
      }
      for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
        const d = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
        if (d < reach) { g.globalAlpha = (1 - d / reach) * .26; g.beginPath(); g.moveTo(points[i].x, points[i].y); g.lineTo(points[j].x, points[j].y); g.stroke(); }
      }
    };
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop);
      if (t - last < 32) return; // Thirty pictures a second are enough for a slow drift.
      draw(Math.min(.1, (t - last) / 1000)); last = t;
    };
    const o = new ResizeObserver(size);
    o.observe(c);
    size();
    if (!lessMotion()) frame = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(frame); o.disconnect(); };
  }, []);
  return <canvas ref={ref} />;
}
