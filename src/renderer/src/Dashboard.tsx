import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelDay, Metrics, Notice, Snapshot, Video } from '../../shared/types';
import { h, useAction } from './bridge';
import { TrendChart } from './chart';
import { ago, count, money, when } from './format';
import { SettingsSheet, VideoSheet } from './sheets';
import { Button, Choices, Icon, Mark, Problem } from './ui';

type Key = 'views' | 'minutes' | 'subscribers' | 'revenue';
const MEASURES: { key: Key; name: string; value: (d: ChannelDay) => number; format: (n: number) => string }[] = [
  { key: 'views', name: 'Views', value: (d) => d.views, format: count },
  { key: 'minutes', name: 'Watch hours', value: (d) => d.minutes / 60, format: (n) => (n < 10 && n % 1 ? n.toFixed(1) : count(n)) },
  { key: 'subscribers', name: 'New subscribers', value: (d) => d.subscribers, format: count },
  { key: 'revenue', name: 'Revenue', value: (d) => d.revenue ?? 0, format: money },
];
const WORKING = new Set(['planning', 'producing', 'describing', 'publishing', 'learning']);

export function Dashboard({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const waiting = s.videos.find((v) => v.status === 'awaiting_approval');
  const video = s.videos.find((v) => v.id === open);
  return (
    <>
      <header className="top">
        <div className="top-name"><Mark size={26} />{s.youtube.channel?.title ?? 'Hydrogen'}</div>
        <div className="top-tools">
          <Choices label="Mode" value={s.settings.mode} options={[{ value: 'manual', label: 'Manual' }, { value: 'auto', label: 'Automatic' }]} onChange={(m) => h.mode(m)} />
          <Bell notices={s.notices} onReview={setOpen} onSettings={() => setSettings(true)} />
          <button type="button" className="icon-button" aria-label="Settings" onClick={() => setSettings(true)}><Icon name="gear" /></button>
        </div>
      </header>
      <main className="dash">
        <Now s={s} waiting={waiting ?? null} onReview={setOpen} />
        <Numbers s={s} />
        <Videos videos={s.videos} onOpen={setOpen} />
        {s.lessons.length > 0 && <section><h2>What Hermes has learned</h2><ul className="lessons">{s.lessons.slice(0, 5).map((l) => <li key={l.id}>{l.text}</li>)}</ul></section>}
      </main>
      {video && <VideoSheet key={video.id} video={video} onClose={() => setOpen(null)} />}
      {settings && <SettingsSheet s={s} onClose={() => setSettings(false)} />}
    </>
  );
}

function Now({ s, waiting, onReview }: { s: Snapshot; waiting: Video | null; onReview: (id: string) => void }) {
  const working = WORKING.has(s.engine.phase);
  const current = s.videos.find((v) => ['planned', 'producing', 'describing', 'publishing'].includes(v.status));
  const latest = working && current ? s.activity.find((a) => a.videoId === current.id) : null;
  if (waiting) return (
    <section className="now attention">
      <img src={`media://${waiting.id}/${waiting.format === 'video' ? 'thumbnail.png' : 'sheet.jpg'}?${waiting.updatedAt}`} alt="" />
      <div className="now-text"><h1>{waiting.title}</h1><p>Finished and waiting for you.</p></div>
      <Button kind="main" onClick={() => onReview(waiting.id)}>Review</Button>
    </section>
  );
  return (
    <section className="now">
      <Mark size={64} moving={working} />
      <div className="now-text">
        <h1>{s.engine.text || 'Starting'}{s.engine.until ? ` ${when(s.engine.until)}` : ''}</h1>
        <p aria-live="polite">{working && current ? <><b>{current.title}</b>{latest && <span>{latest.text}, {ago(latest.at)}</span>}</> : s.engine.phase === 'paused' ? 'Nothing is made or published until you resume. Uploads that are already scheduled still go out.' : s.activity[0]?.text}</p>
      </div>
      <Button onClick={() => h.pause(!s.settings.paused)}><Icon name={s.settings.paused ? 'play' : 'pause'} />{s.settings.paused ? 'Resume' : 'Pause'}</Button>
    </section>
  );
}

function Numbers({ s }: { s: Snapshot }) {
  const [key, setKey] = useState<Key>('views');
  const a = useAction();
  const days = s.days.slice(-28);
  const before = s.days.slice(-56, -28);
  const paid = days.some((d) => d.revenue !== null);
  const m = MEASURES.find((x) => x.key === key)!;
  const points = useMemo(() => days.map((d) => ({ date: d.date, value: m.value(d) })), [s.days, key]);
  if (!days.length) return <section className="numbers-empty"><h2>Last 28 days</h2><p>Numbers appear here about two days after your first video. That is how long YouTube takes to count.</p></section>;
  return (
    <section>
      <div className="section-head"><h2>Last 28 days</h2><button type="button" className="icon-button" aria-label="Refresh the numbers" disabled={a.busy} onClick={() => a.run(h.refresh)}><Icon name="refresh" /></button></div>
      <Problem text={a.error} />
      <div className="stats" role="tablist" aria-label="Measure">
        {MEASURES.map((x) => {
          const total = days.reduce((n, d) => n + x.value(d), 0);
          const past = before.length === 28 ? before.reduce((n, d) => n + x.value(d), 0) : 0;
          const change = past > 0 ? Math.round((total / past - 1) * 100) : null;
          const off = x.key === 'revenue' && !paid;
          return (
            <button key={x.key} type="button" role="tab" aria-selected={key === x.key} disabled={off} onClick={() => setKey(x.key)}>
              <span className="stat-name">{x.name}</span><span className="stat-value">{off ? 'Not yet' : x.format(total)}</span>
              <span className="stat-change">{off ? 'After the Partner Program' : change === null ? '' : `${change >= 0 ? 'Up' : 'Down'} ${Math.abs(change)}%`}</span>
            </button>
          );
        })}
      </div>
      {points.length > 1 && <TrendChart name={m.name} points={points} format={m.format} />}
    </section>
  );
}

const STATE: Partial<Record<Video['status'], string>> = {
  planned: 'Planned', producing: 'Being made', describing: 'Being made', awaiting_approval: 'Waiting for you', publishing: 'Uploading', failed: 'Given up',
};
function Videos({ videos, onOpen }: { videos: (Video & { metrics: Metrics | null })[]; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  if (!videos.length) return null;
  return (
    <section>
      <h2>Videos</h2>
      <table className="videos">
        <thead><tr><th scope="col">Title</th><th scope="col">Views</th><th scope="col">Watched</th><th scope="col">Click rate</th></tr></thead>
        <tbody>
          {videos.slice(0, all ? undefined : 8).map((v) => (
            <tr key={v.id} onClick={() => onOpen(v.id)}>
              <td><button type="button" onClick={(e) => { e.stopPropagation(); onOpen(v.id); }}>{v.title}</button>
                <span>{v.format === 'short' ? 'Short, ' : ''}{v.status === 'published' ? ago(v.publishedAt!) : v.status === 'scheduled' ? `goes out ${when(v.publishAt!)}` : (STATE[v.status] ?? v.status).toLowerCase()}</span></td>
              <td>{v.metrics ? count(v.metrics.views) : ''}</td>
              <td>{v.metrics?.averageViewPercentage !== undefined ? `${Math.round(v.metrics.averageViewPercentage)}%` : ''}</td>
              <td>{v.metrics?.clickRate !== undefined ? `${v.metrics.clickRate.toFixed(1)}%` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {videos.length > 8 && !all && <button type="button" className="link" onClick={() => setAll(true)}>Show all {videos.length}</button>}
    </section>
  );
}

function Bell({ notices, onReview, onSettings }: { notices: Notice[]; onReview: (id: string) => void; onSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const a = useAction();
  const box = useRef<HTMLDivElement>(null);
  const unread = notices.filter((n) => !n.read).length;
  const close = () => { setOpen(false); if (unread) void h.noticesRead(); };
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    addEventListener('mousedown', out); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', out); removeEventListener('keydown', esc); };
  });
  const act = (n: Notice) => {
    const x = n.action!;
    close();
    if (x.type === 'open-url') void h.openUrl(x.url);
    if (x.type === 'review') onReview(x.videoId);
    if (x.type === 'set-mode') void h.mode(x.mode);
    if (x.type === 'resume') void h.pause(false);
    if (x.type === 'connect-youtube' || x.type === 'connect-claude') onSettings();
  };
  return (
    <div className="bell" ref={box}>
      <button type="button" className="icon-button" aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}><Icon name="bell" />{unread > 0 && <i className="badge" />}</button>
      {open && (
        <div className="notices" role="region" aria-label="Notifications">
          {notices.length === 0 && <p className="hint">Nothing needs you. Big decisions by Hermes show up here.</p>}
          <ul>{notices.map((n) => (
            <li key={n.id} data-unread={!n.read}><div className="notice-head"><b>{n.title}</b><span>{ago(n.at)}</span></div><p>{n.body}</p>{n.action && <Button onClick={() => act(n)}>{n.action.label}</Button>}</li>
          ))}</ul>
          <Problem text={a.error} />
        </div>
      )}
    </div>
  );
}
