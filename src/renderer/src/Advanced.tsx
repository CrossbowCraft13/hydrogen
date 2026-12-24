import { useEffect, useMemo, useState } from 'react';
import type { Snapshot, SystemStats, Video } from '../../shared/types';
import { h, useAction } from './bridge';
import { TrendChart } from './chart';
import { clock, count, money, size, took, when } from './format';
import { MEASURES } from './measures';
import { Button, Icon, Problem } from './ui';
import { NodeDot, sentence } from './Web';

export function CallLog({ s }: { s: Snapshot }) {
  const names = useMemo(() => new Map(s.live.nodes.map((n) => [n.id, n.name])), [s.live.nodes]);
  const channel = (id: string | null) => (s.channels.length > 1 && id ? s.channels.find((c) => c.id === id)?.title : null);
  return (
    <section className="panel log">
      <h2>Backend log</h2>
      {s.live.recent.length === 0 ? <p className="hint">Calls show up here as they happen.</p> : (
        <ul>{s.live.recent.slice(0, 40).map((c) => (
          <li key={c.id} data-state={c.ok === null ? 'open' : c.ok ? 'ok' : 'bad'}>
            <time>{clock(c.at)}</time><NodeDot id={c.to} />
            <div><b>{sentence(c, names)}</b><span>{c.text}{channel(c.channelId) ? `, for ${channel(c.channelId)}` : ''}</span></div>
            <span className="log-time">{c.ms === null ? <><span className="spinner" /> <span className="sr">running</span></> : c.ok ? took(c.ms) : `failed, ${took(c.ms)}`}</span>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

export function Services({ s }: { s: Snapshot }) {
  return (
    <section className="panel services">
      <h2>Services</h2>
      <table>
        <thead><tr><th scope="col">Name</th><th scope="col">Calls</th><th scope="col">Failed</th><th scope="col">Average</th></tr></thead>
        <tbody>{s.live.nodes.filter((n) => n.id !== 'hydrogen' && !n.role).map((n) => (
          <tr key={n.id} data-off={!n.ready}><td><NodeDot id={n.id} />{n.name}</td>
            {n.ready || n.calls ? <><td>{n.calls}</td><td>{n.failed}</td><td>{n.averageMs === null ? '' : took(n.averageMs)}</td></> : <td colSpan={3}>{n.id === 'github' ? 'Off in this copy' : 'Not connected'}</td>}</tr>
        ))}</tbody>
      </table>
      <p className="hint">Counted since Hydrogen started at {clock(s.live.startedAt).slice(0, -3)}.</p>
    </section>
  );
}

/** Reads the computer every two seconds while it is on screen. */
export function Computer({ s }: { s: Snapshot }) {
  const [now, setNow] = useState<SystemStats | null>(null);
  const [past, setPast] = useState<number[]>([]);
  useEffect(() => {
    let gone = false;
    const read = () => { if (!document.hidden) h.system().then((x) => { if (!gone) { setNow(x); setPast((p) => [...p, x.cpu].slice(-45)); } }).catch(() => {}); };
    read();
    const t = setInterval(read, 2000);
    return () => { gone = true; clearInterval(t); };
  }, []);
  const W = 240, H = 46;
  const path = past.map((v, i) => `${i ? 'L' : 'M'}${(W - (past.length - 1 - i) * (W / 44)).toFixed(1)} ${(H - 2 - v * (H - 4)).toFixed(1)}`).join('');
  return (
    <section className="panel computer">
      <h2>This computer</h2>
      {now && <>
        <Meter name="Processor" share={now.cpu} text={`${Math.round(now.cpu * 100)}% of ${now.cores} cores`} />
        <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Processor use over the last ${Math.max(2, past.length * 2)} seconds`}><path d={path} vectorEffect="non-scaling-stroke" /></svg>
        <Meter name="Memory" share={now.memoryUsed / now.memoryTotal} text={`${size(now.memoryUsed)} of ${size(now.memoryTotal)}`} />
        <Meter name="Disk" share={1 - now.diskFree / now.diskTotal} text={`${size(now.diskFree)} free`} />
      </>}
      <dl className="pairs">
        <div><dt>Programs running for Hydrogen</dt><dd>{now?.programs ?? ''}</dd></div>
        <div><dt>Rendering</dt><dd>{s.hardware?.renderer ?? 'Checking'}</dd></div>
        <div><dt>Encoding</dt><dd>{s.hardware?.encoderName ?? 'Checking'}</dd></div>
      </dl>
    </section>
  );
}

function Meter({ name, share, text }: { name: string; share: number; text: string }) {
  const v = Math.max(0, Math.min(1, share));
  return <div className="meter"><span>{name}</span><span>{text}</span><div role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}><i style={{ transform: `scaleX(${v})` }} /></div></div>;
}

const hour = (n: number) => new Date(2026, 0, 1, n).toLocaleTimeString('en-US', { hour: 'numeric' });
export function Strategy({ s }: { s: Snapshot }) {
  const p = s.strategy;
  return (
    <section className="panel">
      <h2>Hermes' strategy</h2>
      {p ? <>
        <p className="strategy-focus">{p.focus}</p>
        <dl className="pairs">
          <div><dt>Posts a week</dt><dd>{s.settings.postsPerWeek ?? p.postsPerWeek}</dd></div>
          <div><dt>Best time to post</dt><dd>{hour(p.bestHour)}</dd></div>
          <div><dt>Mix</dt><dd>{p.formatMix}</dd></div>
          <div><dt>Lessons in use</dt><dd>{s.lessons.length === 12 ? '12 or more' : s.lessons.length}</dd></div>
        </dl>
      </> : <p className="hint">Hermes writes a strategy after the first results, about two days after your first video.</p>}
    </section>
  );
}

const NEXT: Partial<Record<Video['status'], string>> = { planned: 'Planned', producing: 'Being made', describing: 'Getting its title', awaiting_approval: 'Waiting for you', publishing: 'Uploading' };
export function Queue({ s, onOpen }: { s: Snapshot; onOpen: (id: string) => void }) {
  const list = s.videos.filter((v) => NEXT[v.status] || v.status === 'scheduled');
  return (
    <section className="panel queue">
      <h2>Up next</h2>
      {list.length === 0 && <p className="hint">Hermes plans the next video when the last one is done.</p>}
      <ul>{list.map((v) => <li key={v.id}><button type="button" onClick={() => onOpen(v.id)}><b>{v.title}</b><span>{v.status === 'scheduled' ? `Goes out ${when(v.publishAt!)}` : NEXT[v.status]}</span></button><p>{v.brief.whyItShouldWork}</p></li>)}</ul>
    </section>
  );
}

/** All four measures at once, each on its own scale. */
export function AllNumbers({ s }: { s: Snapshot }) {
  const days = s.days.slice(-28);
  const a = useAction();
  const paid = days.some((d) => d.revenue !== null);
  return (
    <section className="panel all-numbers">
      <div className="section-head"><h2>Last 28 days</h2><button type="button" className="icon-button" aria-label="Refresh the numbers" disabled={a.busy} onClick={() => a.run(h.refresh)}><Icon name="refresh" /></button></div>
      <Problem text={a.error} />
      <div>{MEASURES.filter((m) => m.key !== 'revenue' || paid).map((m) => (
        <figure key={m.key}><figcaption><span>{m.name}</span><b>{m.format(days.reduce((n, d) => n + m.value(d), 0))}</b></figcaption>
          <TrendChart name={m.name} height={150} points={days.map((d) => ({ date: d.date, value: m.value(d) }))} format={m.format} /></figure>
      ))}</div>
    </section>
  );
}

export function VideoTable({ s, onOpen }: { s: Snapshot; onOpen: (id: string) => void }) {
  const list = s.videos.filter((v) => v.status === 'published');
  if (!list.length) return null;
  const pct = (n?: number) => (n === undefined ? '' : `${n.toFixed(n < 10 ? 1 : 0)}%`);
  return (
    <section className="panel deep">
      <h2>Every number</h2>
      <div className="scroller"><table className="videos">
        <thead><tr>{['Title', 'Views', 'Likes', 'Comments', 'Watched', 'Watch time', 'Shown', 'Click rate', 'Subscribers', 'Revenue', 'Rating'].map((x) => <th key={x} scope="col">{x}</th>)}</tr></thead>
        <tbody>{list.map((v) => { const m = v.metrics; return (
          <tr key={v.id} onClick={() => onOpen(v.id)}>
            <td><button type="button" onClick={(e) => { e.stopPropagation(); onOpen(v.id); }}>{v.title}</button></td>
            <td>{m ? count(m.views) : ''}</td><td>{m ? count(m.likes) : ''}</td><td>{m ? count(m.comments) : ''}</td><td>{pct(m?.averageViewPercentage)}</td>
            <td>{m?.averageViewDuration !== undefined ? took(m.averageViewDuration * 1000) : ''}</td><td>{m?.impressions !== undefined ? count(m.impressions) : ''}</td><td>{pct(m?.clickRate)}</td>
            <td>{m?.subscribersGained !== undefined ? count(m.subscribersGained) : ''}</td><td>{m?.revenue !== undefined ? money(m.revenue) : ''}</td><td>{v.critique ? `${v.critique.score}/10` : ''}</td>
          </tr>); })}</tbody>
      </table></div>
    </section>
  );
}

/** What Hermes decided to use again: the look, and the things that turned out well. */
export function KeptThings({ s }: { s: Snapshot }) {
  const a = useAction();
  const [text, setText] = useState<string | null>(null);
  if (!s.kept.length && !s.style) return null;
  return (
    <section className="panel kept">
      <div className="section-head"><h2>Kept for every video</h2>{text === null && <Button kind="quiet" onClick={() => setText(s.style ?? '')}>Change the look</Button>}</div>
      {text === null ? <p className="strategy-focus">{s.style}</p> : <form onSubmit={(e) => { e.preventDefault(); void a.run(() => h.styleSet(text)).then((ok) => { if (ok) setText(null); }); }}>
        <label className="field"><span>The channel's look</span><textarea rows={5} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="connect-actions"><Button type="submit" kind="main" busy={a.busy}>Save</Button><Button kind="quiet" onClick={() => setText(null)}>Cancel</Button><span className="hint">Leave it empty and Hermes decides again.</span></div>
      </form>}
      {s.kept.length > 0 && <ul>{s.kept.map((k) => <li key={k.id}><div><b>{k.name}</b><p>{k.about}</p><span>{k.uses ? `Used in ${k.uses} more ${k.uses === 1 ? 'video' : 'videos'}` : 'Not used again yet'}</span></div><button type="button" className="icon-button" aria-label={`Stop keeping ${k.name}`} onClick={() => a.run(() => h.keptRemove(k.id))}><Icon name="close" /></button></li>)}</ul>}
      <Problem text={a.error} />
    </section>
  );
}

export function Evidence({ s }: { s: Snapshot }) {
  if (!s.lessons.length) return null;
  return <section className="panel"><h2>What Hermes has learned, and why</h2><ul className="lessons">{s.lessons.map((l) => <li key={l.id}>{l.text}<span className="evidence">{l.evidence}</span></li>)}</ul></section>;
}
