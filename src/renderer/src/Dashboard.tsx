import { useEffect, useMemo, useRef, useState } from 'react';
import type { Metrics, Notice, Snapshot, Video, VideoProgress } from '../../shared/types';
import { flushSync } from 'react-dom';
import { AllNumbers, CallLog, Computer, Evidence, KeptThings, Queue, Services, Strategy, VideoTable } from './Advanced';
import { lessMotion } from './Backdrop';
import { h, useAction } from './bridge';
import { TrendChart } from './chart';
import { ChannelTabs, NudgeButton } from './Channels';
import { CommentsPanel } from './Comments';
import { ago, count, took, when } from './format';
import { Library } from './Library';
import { MEASURES, type Key } from './measures';
import { StyleButton } from './References';
import { SettingsPage, tabFor, type SettingsTab } from './Settings';
import { VideoSheet } from './sheets';
import { Overall, Steps } from './Steps';
import { Showcase } from './Showcase';
import { SingleMain } from './Single';
import { Button, Choices, Icon, Mark, Problem, usePopover } from './ui';
import { Web } from './Web';

const WORKING = new Set(['planning', 'producing', 'describing', 'publishing', 'learning']);

export function Dashboard({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState<SettingsTab>('channel'); // Opens again where it was left.
  const gear = useRef<HTMLButtonElement>(null);
  const closeSettings = () => { flushSync(() => setSettings(false)); gear.current?.focus(); };
  const [library, setLibrary] = useState(false);
  const waiting = s.videos.find((v) => v.status === 'awaiting_approval');
  const video = s.videos.find((v) => v.id === open) ?? [s.showcase.newest, s.showcase.viral].find((v) => v?.id === open);
  const { view } = s.settings;
  if (settings) return <SettingsPage s={s} at={tab} onTab={setTab} onClose={closeSettings} />;
  return (
    <>
      <header className="top">
        <Mark size={26} />
        <ChannelTabs channels={s.channels} at={s.channelId} />
        <div className="top-tools">
          {s.update.phase === 'ready' && <button type="button" className="button update" onClick={() => h.updateInstall()} title={`Hydrogen ${s.update.next} is ready`}><Icon name="refresh" />Update</button>}
          <Choices label="View" value={view} options={[{ value: 'simple', label: 'Simple' }, { value: 'advanced', label: 'Advanced' }]} onChange={(v) => { setLibrary(false); void h.settings({ view: v }); }} />
          {!s.single && <><button type="button" className={`button posted ${library ? 'on' : ''}`} aria-pressed={library} onClick={() => setLibrary(!library)}><Icon name="grid" /><span>Posted</span></button>
          <NudgeButton key={s.channelId} nudges={s.nudges} />
          <StyleButton key={`style-${s.channelId}`} s={s} />
          <Choices label="Mode" value={s.settings.mode} options={[{ value: 'manual', label: 'Manual' }, { value: 'auto', label: 'Automatic' }]} onChange={(m) => h.mode(m)} /></>}
          <PowerButton s={s} />
          <Bell notices={s.notices} onReview={s.single ? () => {} : setOpen} onSettings={(to) => { if (to) setTab(to); setSettings(true); }} />
          <button type="button" ref={gear} className="icon-button gear" aria-label="Settings" onClick={() => setSettings(true)}><Icon name="gear" /></button>
        </div>
      </header>
      {s.single ? <SingleMain key={s.channelId} s={s} order={s.single} now={<Now s={s} waiting={null} onReview={setOpen} />} /> : library ? <Library key={s.channelId} s={s} onOpen={setOpen} onClose={() => setLibrary(false)} /> : <main className={`dash ${view}`} key={`${s.channelId}-${view}`}>
        <div className="dash-main">
          <Now s={s} waiting={waiting ?? null} onReview={setOpen} />
          {view === 'advanced' && <><Web live={s.live} channels={s.channels} progress={s.progress} /><div className="pair"><CallLog s={s} /><Services s={s} /></div></>}
          {view === 'advanced' && s.days.length > 1 ? <AllNumbers s={s} /> : <Numbers s={s} />}
          <CommentsPanel s={s} onOpen={() => { setTab('comments'); setSettings(true); }} />
          {view === 'advanced' ? <>
            <div className="pair thirds"><Queue s={s} onOpen={setOpen} /><Strategy s={s} /><Computer s={s} /></div>
            <VideoTable s={s} onOpen={setOpen} />
            <KeptThings s={s} />
            <Evidence s={s} />
          </> : (s.videos.length > 0 || s.lessons.length > 0) && (
            <div className="pair">
              <Videos videos={s.videos} progress={s.progress} onOpen={setOpen} />
              {s.lessons.length > 0 && <section className="panel"><h2>What Hermes has learned</h2><ul className="lessons">{s.lessons.slice(0, 6).map((l) => <li key={l.id}>{l.text}</li>)}</ul></section>}
            </div>
          )}
        </div>
        <Showcase s={s} onOpen={setOpen} />
      </main>}
      {video && <VideoSheet key={video.id} video={video} progress={s.progress?.videoId === video.id ? s.progress : null} onClose={() => setOpen(null)} />}
    </>
  );
}

/** One switch. Lit means: sleep when there is nothing to do, wake when there is. */
function PowerButton({ s }: { s: Snapshot }) {
  const a = useAction();
  const { open, setOpen, box } = usePopover();
  const on = s.settings.powerControl;
  const { problem, wakeBlocked, wakeAt } = s.power;
  // Said once when it is switched on, not all the time.
  useEffect(() => { if (on && wakeBlocked) setOpen(true); }, [on, wakeBlocked]);
  const press = () => {
    if (!on && problem) { setOpen(!open); return; }
    void h.settings({ powerControl: !on });
    setOpen(false);
  };
  const text = problem ?? (on ? `Power control is on. The computer sleeps when everything is done${wakeAt ? ` and wakes ${when(wakeAt)}` : ''}.` : 'Power control is off. The computer stays on.');
  return (
    <div className="pop-anchor" ref={box}>
      <button type="button" className={`icon-button power ${on ? 'lit' : ''}`} aria-pressed={on} aria-label="Power control" title={text} onClick={press}><Icon name="power" /></button>
      {open && (problem || wakeBlocked) && <div className="popover power-box" role="region" aria-label="Power control">
        {on && wakeBlocked ? <><p>Windows is set never to wake up by itself, so Hydrogen will not put the computer to sleep.</p><Button kind="main" busy={a.busy} onClick={() => a.run(h.powerAllowWake)}>Allow waking up</Button><Problem text={a.error} /></> : <p>{problem}</p>}
      </div>}
    </div>
  );
}

/** Says why the computer is still on, because a lit button that does nothing explains nothing. */
function StillOn({ s }: { s: Snapshot }) {
  const a = useAction();
  const { problem, wakeBlocked, wakeAt, sleepAt, held } = s.power;
  if (!s.settings.powerControl || sleepAt || !['idle', 'waiting'].includes(s.engine.phase)) return null;
  const [text, label, act] = problem ? [`The computer stays on. ${problem}`]
    : wakeBlocked ? ['The computer stays on, because Windows is set never to wake up by itself.', 'Allow waking up', h.powerAllowWake] as const
      : held ? [held.background ? 'Another program asks Windows to stay awake, so the computer sleeps after 30 minutes without mouse or keyboard instead of 5.' : `Another program kept the screen on, as for a film, so the computer did not sleep. Hydrogen last tried ${when(held.at)}.`, 'Sleep anyway', () => h.settings({ sleepAnyway: true })] as const
        : [`The computer sleeps after 5 minutes without mouse or keyboard${wakeAt ? ' and wakes in time for the next piece of work' : ''}.`];
  return <div className="still-on"><Icon name="power" /><p>{text}</p>{act && <Button busy={a.busy} onClick={() => a.run(act)}>{label}</Button>}<Problem text={a.error} /></div>;
}

/** The last minute before the computer sleeps. */
function Countdown({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, []);
  return <div className="countdown" role="status"><Icon name="power" /><p>Everything is done. Going to sleep in {Math.max(0, Math.ceil((at - now) / 1000))} seconds.</p><Button onClick={() => h.stayAwake()}>Stay awake</Button></div>;
}

function Now({ s, waiting, onReview }: { s: Snapshot; waiting: Video | null; onReview: (id: string) => void }) {
  const working = WORKING.has(s.engine.phase);
  const current = s.videos.find((v) => ['planned', 'producing', 'describing', 'publishing'].includes(v.status));
  const latest = working && current ? s.activity.find((a) => a.videoId === current.id) : null;
  if (waiting) return (
    <section className="panel now attention">
      <div className="now-row">
      <img src={`media://${waiting.id}/${waiting.format === 'video' ? 'thumbnail.png' : 'sheet.jpg'}?${waiting.updatedAt}`} alt="" />
      <div className="now-text"><h1>{waiting.title}</h1><p>Finished and waiting for you.{s.progress?.spent ? ` It took ${took(s.progress.spent)} to make.` : ''}</p></div>
      <Button kind="main" onClick={() => onReview(waiting.id)}>Review</Button>
      </div>
      {s.progress && <Steps progress={s.progress} deep={s.settings.view === 'advanced'} />}
    </section>
  );
  const stand = s.using.claude && s.using.claude !== s.settings.provider ? s.providers.find((p) => p.id === s.using.claude)?.name : null;
  return (
    <section className="panel now">
      {s.power.sleepAt && <Countdown at={s.power.sleepAt} />}
      <div className="now-row">
      <Mark size={64} moving={working} />
      <div className="now-text">
        <h1>{s.engine.text || 'Starting'}{s.engine.until ? ` ${when(s.engine.until)}` : ''}</h1>
        {stand && working && <p className="stand-in">{stand} stands in until the limit ends.</p>}
        <p aria-live="polite">{working && current ? <><b>{current.title}</b>{latest && <span>{latest.text}, {ago(latest.at)}</span>}</> : s.engine.phase === 'paused' ? s.single ? 'Your video goes on from here when you resume.' : 'Nothing is made or published until you resume. Uploads that are already scheduled still go out.' : s.activity[0]?.text}</p>
      </div>
      {s.progress && working && <Overall progress={s.progress} />}
      <Button onClick={() => h.pause(!s.settings.paused)}><Icon name={s.settings.paused ? 'play' : 'pause'} />{s.settings.paused ? 'Resume' : 'Pause'}</Button>
      </div>
      <StillOn s={s} />
      {s.progress && <Steps progress={s.progress} deep={s.settings.view === 'advanced'} />}
    </section>
  );
}

/** Counts up to a new value instead of jumping to it. */
function Rolling({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(lessMotion() ? value : 0);
  const from = useRef(shown);
  useEffect(() => {
    if (lessMotion()) { setShown(value); return; }
    const start = performance.now(), a = from.current;
    let f = 0;
    const go = (t: number) => {
      const k = Math.min(1, (t - start) / 900), e = 1 - (1 - k) ** 4;
      from.current = k === 1 ? value : a + (value - a) * e;
      setShown(from.current);
      if (k < 1) f = requestAnimationFrame(go);
    };
    f = requestAnimationFrame(go);
    return () => cancelAnimationFrame(f);
  }, [value]);
  return <>{format(shown)}</>;
}

function Numbers({ s }: { s: Snapshot }) {
  const [key, setKey] = useState<Key>('views');
  const a = useAction();
  const days = s.days.slice(-28);
  const before = s.days.slice(-56, -28);
  const paid = days.some((d) => d.revenue !== null);
  const m = MEASURES.find((x) => x.key === key)!;
  const points = useMemo(() => days.map((d) => ({ date: d.date, value: m.value(d) })), [s.days, key]);
  if (!days.length) return <section className="panel numbers-empty"><h2>Last 28 days</h2><p>Numbers appear here about two days after your first video. That is how long YouTube takes to count.</p></section>;
  return (
    <section className="panel numbers">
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
              <span className="stat-name">{x.name}</span><span className="stat-value">{off ? 'Not yet' : <Rolling value={total} format={x.format} />}</span>
              <span className="stat-change">{off ? 'After the Partner Program' : change === null ? '' : `${change >= 0 ? 'Up' : 'Down'} ${Math.abs(change)}%`}</span>
            </button>
          );
        })}
      </div>
      {points.length > 1 && <TrendChart name={m.name} points={points} format={m.format} height={Math.round(Math.max(210, Math.min(330, innerHeight * .27)))} />}
    </section>
  );
}

const STATE: Partial<Record<Video['status'], string>> = {
  planned: 'Planned', producing: 'Being made', describing: 'Being made', awaiting_approval: 'Waiting for you', publishing: 'Uploading', failed: 'Given up',
};
function Videos({ videos, progress, onOpen }: { videos: (Video & { metrics: Metrics | null })[]; progress: VideoProgress | null; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  if (!videos.length) return null;
  return (
    <section className="panel">
      <h2>Videos</h2>
      <table className="videos">
        <thead><tr><th scope="col">Title</th><th scope="col">Views</th><th scope="col">Watched</th><th scope="col">Click rate</th></tr></thead>
        <tbody>
          {videos.slice(0, all ? undefined : 8).map((v) => (
            <tr key={v.id} onClick={() => onOpen(v.id)}>
              <td><button type="button" onClick={(e) => { e.stopPropagation(); onOpen(v.id); }}>{v.title}</button>
                <span>{v.format === 'short' ? 'Short, ' : ''}{v.status === 'published' ? ago(v.publishedAt!) : v.status === 'scheduled' ? `goes out ${when(v.publishAt!)}` : `${(STATE[v.status] ?? v.status).toLowerCase()}${progress?.videoId === v.id ? `, ${progress.estimate ? 'about ' : ''}${progress.percent}%` : ''}`}</span></td>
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

function Bell({ notices, onReview, onSettings }: { notices: Notice[]; onReview: (id: string) => void; onSettings: (tab: SettingsTab | null) => void }) {
  const a = useAction();
  const unread = notices.filter((n) => !n.read).length;
  const { open, setOpen, box } = usePopover(() => { if (unread) void h.noticesRead(); });
  const act = (n: Notice) => {
    const x = n.action!;
    setOpen(false);
    if (x.type === 'open-url') void h.openUrl(x.url);
    if (x.type === 'review') onReview(x.videoId);
    if (x.type === 'set-mode') void h.mode(x.mode);
    if (x.type === 'resume') void h.pause(false);
    const tab = tabFor(x.type);
    if (tab) onSettings(tab);
  };
  return (
    <div className="pop-anchor bell" ref={box}>
      <button type="button" className="icon-button" aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} aria-expanded={open} data-unread={unread > 0} onClick={() => setOpen(!open)}><Icon name="bell" />{unread > 0 && <i className="badge" />}</button>
      {open && (
        <div className="popover notices" role="region" aria-label="Notifications">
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
