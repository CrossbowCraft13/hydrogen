import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelTab, Live, LiveCall, Role, VideoProgress } from '../../shared/types';
import { lessMotion } from './Backdrop';
import { ago, took } from './format';

/** One color and one drawing for everything Hydrogen talks to. */
const LOOK: Record<string, { color: string; icon: string }> = {
  hydrogen: { color: 'var(--accent)', icon: '' },
  ai: { color: '#5b8def', icon: 'M7 7h10v10H7ZM10 3.500V7M14 3.500V7M10 17v3.500M14 17v3.500M3.500 10H7M3.500 14H7M17 10h3.500M17 14h3.500' },
  claude: { color: '#e07a4f', icon: 'M12 4v16M4 12h16M6.5 6.5l11 11M17.5 6.5l-11 11' },
  hermes: { color: '#9a7bff', icon: 'M4 7c6 0 9 1 16-2-1 5-4 7-8 7.500 3 .5 5 0 6-.5-2 4-5 5-9 4.500l-3 3.500C6 15 4 12 4 7Z' },
  youtube: { color: '#f2495c', icon: 'M5 6.500h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM10.500 9.500v5l4-2.500Z' },
  analytics: { color: '#f0a92e', icon: 'M5 20v-7M12 20V5M19 20v-11' },
  github: { color: '#8494a7', icon: 'M12 4v11M7.500 11l4.500 4.500 4.500-4.500M5 20h14' },
  files: { color: '#5aa9e6', icon: 'M6 3.500h8l4 4v13H6ZM14 3.500v4h4' },
  ffmpeg: { color: '#3fb56b', icon: 'M4 5h16v14H4ZM8 5v14M16 5v14M4 12h16' },
  blender: { color: '#f5813b', icon: 'M12 3l8 4.500v9L12 21l-8-4.500v-9ZM12 12l8-4.500M12 12 4 7.500M12 12v9' },
  filmcraft: { color: '#e35fa6', icon: 'M4 10h16v9H4ZM4 10l1-4.500 15-1.500M9 5l2 4M14 4.500l2 4' },
  effectcraft: { color: '#c06be8', icon: 'M12 4l1.800 5.200L19 11l-5.200 1.800L12 18l-1.800-5.200L5 11l5.200-1.800ZM19 17v3M17.500 18.500h3' },
  anicraft: { color: '#38b6c9', icon: 'M12 7.500a2.500 2.500 0 1 0-.01 0ZM12 8v6M7 10l5 1.500 5-1.500M12 14l-3.500 6M12 14l3.500 6' },
  soundcraft: { color: '#4dc3a0', icon: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 10.500v3' },
  photocraft: { color: '#7f95ff', icon: 'M4 5h16v14H4ZM4 16l5-5 4 4 2.500-2.500L20 17M15.500 9.500h.01' },
  vectorcraft: { color: '#b2b83a', icon: 'M5 19C5 10 10 5 19 5M3.500 17.500h3v3h-3ZM17.500 3.500h3v3h-3Z' },
  materialcraft: { color: '#c98a5a', icon: 'M12 4a8 8 0 1 0 .01 0ZM8 9c2-2 5-2 7 0' },
  texturecraft: { color: '#8fae5d', icon: 'M4 4h7v7H4ZM13 13h7v7h-7ZM13 4h7v7h-7ZM4 13h7v7H4Z' },
};
/** A specialist is a Claude too, so it has Claude's color. The drawing says what its job is. */
const JOBS: Record<Role, string> = {
  voice: 'M12 4a2.500 2.500 0 0 1 2.500 2.500v5a2.500 2.500 0 0 1-5 0v-5A2.500 2.500 0 0 1 12 4ZM6.500 11.500a5.500 5.500 0 0 0 11 0M12 17v3', model: 'M12 3.500l7 4v9l-7 4-7-4v-9ZM5 7.500l7 4 7-4M12 11.500v9', scene: 'M4 6h16v12H4ZM10 9.500v5l4-2.500Z',
  sound: 'M9 17.500a2.500 2 0 1 1-.01-.5V6l9-2v11.500a2.500 2 0 1 1-.01-.5', thumbnail: 'M4 5h16v14H4ZM4 16l5-5 4 4 2.500-2.500L20 17',
};
const isCrew = (id: string) => id.startsWith('crew:');
const look = (id: string) => LOOK[isCrew(id) ? 'claude' : id] ?? { color: '#8494a7', icon: 'M12 5v14M5 12h14' };

/** Where things hang, from -1 to 1 in both directions. Claude's own tools fan out around Claude. */
const FIXED: Record<string, [number, number]> = { hydrogen: [-.2, 0], hermes: [-.34, -.74], claude: [.34, 0], ai: [.12, -.62], youtube: [-.84, -.3], analytics: [-.8, .5], github: [-.1, .86] };
/** With a team, everything moves over to make room between Claude and the tools. */
const WITH_TEAM: Record<string, [number, number]> = { ...FIXED, hydrogen: [-.42, .06], hermes: [-.5, -.76], claude: [-.08, 0], ai: [-.14, -.7], youtube: [-.92, -.34], analytics: [-.88, .46], github: [-.38, .86] };
/** From top to bottom in two columns, so that names have room. */
const columns = (ids: string[], x: number, wide: number) => Object.fromEntries(ids.map((id, i) => [id, [x + (i % 2 ? wide : 0), ids.length === 1 ? 0 : -.88 + (1.76 * i) / (ids.length - 1)] as [number, number]]));
function place(ids: string[]): Record<string, [number, number]> {
  const crew = ids.filter(isCrew);
  const tools = ids.filter((id) => !FIXED[id] && !isCrew(id));
  if (crew.length) return { ...WITH_TEAM, ...columns(crew, .22, .17), ...columns(tools, .72, .2) };
  return { ...FIXED, ...Object.fromEntries(tools.map((id, i) => {
    const a = (-112 + (i * 224) / Math.max(1, tools.length - 1)) * Math.PI / 180;
    return [id, [.34 + .56 * Math.cos(a), .9 * Math.sin(a)] as [number, number]];
  })) };
}
const HOME_LINKS: [string, string][] = [['hydrogen', 'claude'], ['hydrogen', 'hermes'], ['hydrogen', 'youtube'], ['hydrogen', 'analytics'], ['hermes', 'analytics'], ['hydrogen', 'github'], ['hermes', 'claude']];

interface Body { x: number; y: number; /** Where it hangs, on the way to its place. */ hx: number; hy: number; dx: number; dy: number; vx: number; vy: number; held: boolean; clock: number; calm: number }
interface Spark { from: string; to: string; t: number; speed: number; size: number; color: string; back: boolean }

/** Specialists that are done are not in the list any more, but their calls are still in the log. */
const plain = (id: string) => (isCrew(id) ? id.split(':').pop()!.replace(/-/g, ' ').replace(/^./, (x) => x.toUpperCase()) : id);
export const sentence = (c: LiveCall, names: Map<string, string>) => `${names.get(c.from) ?? plain(c.from)} to ${names.get(c.to) ?? plain(c.to)}`;

/** Everything Hydrogen talks to, as a web. Light runs along a thread while two of them are talking. */
export function Web({ live, channels, progress }: { live: Live; channels: ChannelTab[]; progress: VideoProgress | null }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const now = useRef(live);
  now.current = live;
  const [picked, setPicked] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const focus = useRef<string | null>(null);
  focus.current = over ?? picked;
  const pointed = useRef<string | null>(null);
  pointed.current = over;

  const ids = live.nodes.map((n) => n.id).join();
  const names = useMemo(() => new Map(live.nodes.map((n) => [n.id, n.name])), [ids]);
  const talking = new Set(live.active.flatMap((c) => [c.from, c.to]));
  const shown = live.nodes.find((n) => n.id === (over ?? picked));
  // What someone is doing says more than who asked for it.
  const doing = shown && live.active.findLast((c) => c.from === shown.id && c.from !== 'hydrogen');
  const team = live.nodes.some((n) => n.role);
  const everyone = useRef(new Map<string, Body>());
  const seenCall = useRef<number | null>(null);
  const latest = live.active.at(-1);
  const step = progress?.steps.find((x) => x.state === 'active');

  useEffect(() => {
    const c = canvas.current!, el = box.current!, g = c.getContext('2d')!;
    const list = ids.split(',');
    const at = place(list);
    const crew = list.filter(isCrew);
    const links = [...HOME_LINKS, ...list.filter((id) => (crew.length ? isCrew(id) : !FIXED[id])).map((id) => ['claude', id] as [string, string])];
    const rim = list.filter((id) => id !== 'hydrogen' && id !== 'claude' && !isCrew(id))
      .sort((a, b) => Math.atan2(at[a][1], at[a][0]) - Math.atan2(at[b][1], at[b][0]));
    const still = lessMotion();
    // Who stays, stays where it is. A new specialist comes out of Claude.
    const bodies = everyone.current;
    for (const id of [...bodies.keys()]) if (!list.includes(id)) bodies.delete(id);
    for (const id of list) if (!bodies.has(id)) { const from = isCrew(id) && bodies.get('claude'); bodies.set(id, { x: 0, y: 0, hx: from ? from.hx : at[id][0], hy: from ? from.hy : at[id][1], dx: 0, dy: 0, vx: 0, vy: 0, held: false, clock: 0, calm: 0 }); }
    let sparks: Spark[] = [];
    let seen = seenCall.current ?? now.current.recent[0]?.id ?? 0;
    let w = 0, H = 0, frame = 0, last = performance.now(), feed = 0;
    let colors: Record<string, string> = {}, ink = '';

    const paint = () => { // Theme colors are read again now and then, so a new theme shows without a reload.
      const css = getComputedStyle(document.documentElement);
      ink = css.getPropertyValue('--ink').trim();
      const accent = css.getPropertyValue('--accent').trim();
      colors = Object.fromEntries(list.map((id) => [id, look(id).color.startsWith('var') ? accent : look(id).color]));
    };
    const size = () => {
      const scale = Math.min(devicePixelRatio, 2);
      w = el.clientWidth; H = el.clientHeight;
      c.width = w * scale; c.height = H * scale;
      g.setTransform(scale, 0, 0, scale, 0, 0);
      if (still) step(0);
    };
    const bend = (a: Body, b: Body, t: number, sway: number): [number, number] => {
      const mx = (a.x + b.x) / 2 - (b.y - a.y) * sway, my = (a.y + b.y) / 2 + (b.x - a.x) * sway, u = 1 - t;
      return [u * u * a.x + 2 * u * t * mx + t * t * b.x, u * u * a.y + 2 * u * t * my + t * t * b.y];
    };
    const swayOf = (a: string, b: string, time: number) => .1 + Math.sin(time / 2600 + (a.length * 7 + b.length * 3)) * .035;

    const step = (dt: number) => {
      const time = still ? 0 : last;
      const { active, recent } = now.current;
      list.forEach((id, i) => {
        const b = bodies.get(id)!;
        if (!b.held) { // A soft spring pulls a dragged bubble home.
          b.vx += (-b.dx * 90 - b.vx * 9) * dt; b.vy += (-b.dy * 90 - b.vy * 9) * dt;
          b.dx += b.vx * dt; b.dy += b.vy * dt;
        }
        const ease = still ? 1 : Math.min(1, dt * 3.5);
        b.hx += (at[id][0] - b.hx) * ease; b.hy += (at[id][1] - b.hy) * ease;
        // A bubble holds still under the pointer, so it is easy to click.
        b.calm += ((pointed.current === id ? 1 : 0) - b.calm) * Math.min(1, dt * 9);
        b.clock += still ? 0 : dt * 1000 * (1 - b.calm);
        const bob = still ? 0 : id === 'hydrogen' ? 2 : 5;
        b.x = w / 2 + b.hx * (w / 2 - 54) + Math.sin(b.clock / 1700 + i * 1.7) * bob + b.dx;
        b.y = H / 2 - 8 + b.hy * (H / 2 - 52) + Math.cos(b.clock / 1900 + i * 2.3) * bob + b.dy;
        const btn = buttons.current.get(id);
        if (btn) btn.style.transform = `translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px)`;
      });
      if (!still) {
        for (const call of recent) if (call.id > seen && bodies.has(call.from) && bodies.has(call.to)) for (let n = 0; n < 7; n++) sparks.push({ from: call.from, to: call.to, t: -n * .06, speed: .95, size: 3.2 - n * .28, color: colors[call.to], back: false });
        seen = seenCall.current = Math.max(seen, recent[0]?.id ?? 0);
        feed += dt;
        if (feed > .19) { feed = 0; for (const call of active) { const back = Math.random() < .35; sparks.push({ from: call.from, to: call.to, t: 0, speed: .5 + Math.random() * .25, size: 1.6 + Math.random() * 1.3, color: colors[back ? call.from : call.to], back }); } }
        sparks = sparks.filter((s) => (s.t += s.speed * dt) < 1 && bodies.has(s.from) && bodies.has(s.to)).slice(-400);
      }

      g.clearRect(0, 0, w, H);
      const mid = bodies.get('hydrogen')!;
      // The spiral of the web: threads between neighbours, at three distances from the middle.
      g.strokeStyle = ink;
      g.lineWidth = 1;
      for (const [k, alpha] of [[.36, .07], [.68, .08], [1, .1]] as const) {
        g.globalAlpha = alpha;
        g.beginPath();
        rim.forEach((id, i) => {
          const a = bodies.get(id)!, b = bodies.get(rim[(i + 1) % rim.length])!;
          const p = [mid.x + (a.x - mid.x) * k, mid.y + (a.y - mid.y) * k], q = [mid.x + (b.x - mid.x) * k, mid.y + (b.y - mid.y) * k];
          const cx = (p[0] + q[0]) / 2, cy = (p[1] + q[1]) / 2;
          g.moveTo(p[0], p[1]);
          g.quadraticCurveTo(cx + (mid.x - cx) * .12, cy + (mid.y - cy) * .12, q[0], q[1]);
        });
        g.stroke();
      }
      const used = active.map((x) => [x.from, x.to] as [string, string]).filter(([a, b]) => !links.some(([c, d]) => (c === a && d === b) || (c === b && d === a)));
      for (const [a, b] of [...links, ...used]) {
        const A = bodies.get(a), B = bodies.get(b);
        if (!A || !B) continue;
        const on = active.some((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
        const lit = focus.current === a || focus.current === b;
        const s = swayOf(a, b, time);
        g.beginPath();
        g.moveTo(A.x, A.y);
        g.quadraticCurveTo((A.x + B.x) / 2 - (B.y - A.y) * s, (A.y + B.y) / 2 + (B.x - A.x) * s, B.x, B.y);
        g.strokeStyle = on || lit ? colors[b] : ink;
        if (on) { g.globalAlpha = .16; g.lineWidth = 8; g.stroke(); }
        g.globalAlpha = on ? .9 : lit ? .6 : .2;
        g.lineWidth = on ? 1.8 : 1.2;
        g.stroke();
      }
      for (const p of sparks) {
        if (p.t < 0) continue;
        const [x, y] = bend(bodies.get(p.from)!, bodies.get(p.to)!, p.back ? 1 - p.t : p.t, swayOf(p.from, p.to, time));
        const edge = Math.min(1, p.t * 6, (1 - p.t) * 6);
        g.fillStyle = p.color;
        g.globalAlpha = .22 * edge; g.beginPath(); g.arc(x, y, p.size * 2.6, 0, 7); g.fill();
        g.globalAlpha = edge; g.beginPath(); g.arc(x, y, p.size, 0, 7); g.fill();
      }
      g.globalAlpha = 1;
    };
    const loop = (t: number) => { frame = requestAnimationFrame(loop); const dt = Math.min(.05, (t - last) / 1000); last = t; step(dt); };

    let grab: { id: string; x: number; y: number } | null = null;
    const down = (e: globalThis.PointerEvent) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-node]')?.dataset.node;
      if (!id || still) return;
      const b = bodies.get(id)!;
      grab = { id, x: e.clientX - b.dx, y: e.clientY - b.dy };
      b.held = true; b.vx = b.vy = 0;
    };
    const move = (e: globalThis.PointerEvent) => { if (grab) { const b = bodies.get(grab.id)!; b.dx = e.clientX - grab.x; b.dy = e.clientY - grab.y; } };
    const up = () => { if (grab) { bodies.get(grab.id)!.held = false; grab = null; } };
    el.addEventListener('pointerdown', down); addEventListener('pointermove', move); addEventListener('pointerup', up);

    paint();
    const o = new ResizeObserver(size);
    o.observe(el);
    size();
    const repaint = setInterval(() => { paint(); if (still) step(0); }, 800);
    if (!still) frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame); clearInterval(repaint); o.disconnect();
      el.removeEventListener('pointerdown', down); removeEventListener('pointermove', move); removeEventListener('pointerup', up);
    };
  }, [ids]);

  return (
    <section className="panel web" aria-label="Live connections">
      <div className="section-head"><h2>Live web</h2><p className="web-now" aria-live="off">{latest ? `${sentence(latest, names)}: ${latest.text}` : 'Nothing is being sent right now.'}</p></div>
      <div className="web-box" ref={box}>
        <canvas ref={canvas} aria-hidden="true" />
        {live.nodes.map((n) => (
          <button key={n.id} type="button" data-node={n.id} ref={(b) => { if (b) buttons.current.set(n.id, b); else buttons.current.delete(n.id); }}
            className={`node ${talking.has(n.id) ? 'talking' : ''} ${n.ready ? '' : 'absent'} ${n.id === 'hydrogen' ? 'middle' : ''}`} style={{ '--node': look(n.id).color } as React.CSSProperties}
            data-crew={n.role ? '' : undefined} aria-pressed={picked === n.id} onClick={() => setPicked(picked === n.id ? null : n.id)} onPointerEnter={() => setOver(n.id)} onPointerLeave={() => setOver(null)} onFocus={() => setOver(n.id)} onBlur={() => setOver(null)}>
            <span className="bubble">{n.id === 'hydrogen'
              ? <svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="15" fill="currentColor" /><circle cx="50" cy="50" r="38" fill="none" stroke="currentColor" strokeWidth="4" opacity=".5" /><g className="electron"><circle cx="50" cy="12" r="8" style={{ fill: 'currentColor' }} /></g></svg>
              : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={n.role ? JOBS[n.role] : look(n.id).icon} /></svg>}</span>
            <span className="node-name">{n.id === 'claude' && team ? 'Supervisor' : n.name}{step?.who === n.id && <b> {step.percent}%</b>}</span>
          </button>
        ))}
        {shown && (
          <div className="web-card" role="status">
            <b>{shown.name}</b>
            <span>{!shown.ready ? 'Not connected' : talking.has(shown.id) ? 'Working now' : 'Resting'}</span>
            {doing && <span>{doing.text}</span>}
            {shown.last && !doing && <span>{shown.last.text}, {ago(shown.last.at)}</span>}
            {shown.id !== 'hydrogen' && <span>{shown.calls} {shown.calls === 1 ? 'call' : 'calls'}{shown.averageMs !== null ? `, ${took(shown.averageMs)} on average` : ''}{shown.failed ? `, ${shown.failed} failed` : ''}</span>}
          </div>
        )}
      </div>
      {channels.length > 1 && <p className="hint">Shows all {channels.length} channels together.</p>}
    </section>
  );
}

export function NodeDot({ id }: { id: string }) { return <i className="node-dot" style={{ background: look(id).color }} />; }
