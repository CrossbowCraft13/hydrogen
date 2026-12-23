import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { LibraryItem, Snapshot } from '../../shared/types';
import { h, useAction } from './bridge';
import { ago, count, money, took } from './format';
import { Button, Choices, Icon, Problem, Sheet } from './ui';

type Show = 'all' | 'video' | 'short';
type Order = 'new' | 'views' | 'speed' | 'score';
const ORDERS: Record<Order, (i: LibraryItem) => number> = { new: (i) => i.publishedAt, views: (i) => i.metrics.views, speed: (i) => i.viewsPerHour, score: (i) => i.score ?? -1 };
const times = (n: number) => `${n >= 10 ? Math.round(n) : n.toFixed(1)}x`;
const length = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** Everything that is live on the channel. Pointing at one shows how it is doing. */
export function Library({ s, onOpen, onClose }: { s: Snapshot; onOpen: (id: string) => void; onClose: () => void }) {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [show, setShow] = useState<Show>('all');
  const [order, setOrder] = useState<Order>('new');
  const [doomed, setDoomed] = useState<LibraryItem | null>(null);
  const a = useAction();
  useEffect(() => {
    let gone = false;
    const take = (fresh: boolean) => h.library(fresh).then((x) => { if (!gone) setItems(x); });
    void take(false).then(() => a.run(() => take(true)));
    return () => { gone = true; };
  }, []);
  const list = useMemo(() => (items ?? []).filter((i) => show === 'all' || i.format === show).sort((x, y) => ORDERS[order](y) - ORDERS[order](x)), [items, show, order]);
  const best = Math.max(0, ...(items ?? []).map((i) => i.timesUsual ?? 0));
  return (
    <main className="library">
      <div className="library-head">
        <button type="button" className="icon-button" aria-label="Back to the dashboard" onClick={onClose}><Icon name="back" /></button>
        <h1>Posted</h1>
        <span className="hint" role="status">{a.busy ? <><span className="spinner" /> Getting the latest numbers</> : items ? `${list.length} ${list.length === 1 ? 'post' : 'posts'}` : ''}</span>
        <Choices label="Show" value={show} options={[{ value: 'all', label: 'All' }, { value: 'video', label: 'Videos' }, { value: 'short', label: 'Shorts' }]} onChange={setShow} />
        <Choices label="Order" value={order} options={[{ value: 'new', label: 'Newest' }, { value: 'views', label: 'Most views' }, { value: 'speed', label: 'Rising' }, { value: 'score', label: 'Best score' }]} onChange={setOrder} />
      </div>
      <Problem text={a.error} />
      {items && !list.length && !a.busy && <p className="library-empty">{items.length ? 'Nothing of this kind is posted yet.' : 'Nothing is posted yet. Your videos appear here as soon as they are live.'}</p>}
      <ul className="posts">
        {list.map((i, n) => <Post key={i.youtubeId} i={i} n={n} top={best >= 1.5 && i.timesUsual === best} made={s.videos.some((v) => v.id === i.videoId)} onOpen={onOpen} onDelete={() => setDoomed(i)} />)}
      </ul>
      {doomed && <Delete i={doomed} onClose={() => setDoomed(null)} onGone={() => { setItems((x) => x?.filter((y) => y.youtubeId !== doomed.youtubeId) ?? null); setDoomed(null); }} />}
      {list.some((i) => i.score !== null) && <p className="hint library-note">The score is Hydrogen's own, not YouTube's. It compares a post with the others of its kind on this channel: views per day, share watched, engagement and click rate.</p>}
    </main>
  );
}

/** The last question before a video is gone. Nobody but the owner can get here. */
function Delete({ i, onClose, onGone }: { i: LibraryItem; onClose: () => void; onGone: () => void }) {
  const a = useAction();
  return (
    <Sheet title="Delete from YouTube?" onClose={onClose}>
      <p className="doomed"><b>{i.title}</b> and its {count(i.metrics.views)} views, comments and link will be gone for good. YouTube has no way to bring them back.{i.videoId ? ' The video file stays on this computer.' : ''}</p>
      <Problem text={a.error} />
      <div className="review-actions"><Button kind="danger" busy={a.busy} onClick={async () => { if (await a.run(() => h.libraryDelete(i.youtubeId))) onGone(); }}>Delete for good</Button><Button autoFocus onClick={onClose}>Keep it</Button></div>
    </Sheet>
  );
}

function Post({ i, n, top, made, onOpen, onDelete }: { i: LibraryItem; n: number; top: boolean; made: boolean; onOpen: (id: string) => void; onDelete: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [broken, setBroken] = useState(false);
  const m = i.metrics;
  const local = i.videoId ? `media://${i.videoId}/` : null;
  const picture = local && i.format === 'video' ? `${local}thumbnail.png` : i.thumbnail;
  const enter = () => { setNear(true); void video.current?.play().catch(() => {}); };
  const leave = () => { setNear(false); video.current?.pause(); };
  const facts: [string, string | null][] = [
    [i.recent ? 'Views per hour, lately' : 'Views per hour, average', i.viewsPerHour < 10 ? i.viewsPerHour.toFixed(1) : count(i.viewsPerHour)],
    ['Engagement', i.engagement === null ? null : `${i.engagement.toFixed(1)}%`],
    ['Watched', m.averageViewPercentage === undefined ? null : `${Math.round(m.averageViewPercentage)}%`],
    ['Average watch', m.averageViewDuration === undefined ? null : took(m.averageViewDuration * 1000)],
    ['Click rate', m.clickRate === undefined ? null : `${m.clickRate.toFixed(1)}%`],
    ['Shown', m.impressions === undefined ? null : `${count(m.impressions)} times`],
    ['Likes', count(m.likes)], ['Comments', count(m.comments)],
    ['New subscribers', m.subscribersGained === undefined ? null : count(m.subscribersGained)],
    ['Revenue', m.revenue === undefined ? null : money(m.revenue)],
  ];
  return (
    <li className={`post ${i.format}`} data-near={near} style={{ '--n': Math.min(n, 14) } as CSSProperties} onPointerEnter={enter} onPointerLeave={leave} onFocus={enter} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) leave(); }}>
      <button type="button" className="post-picture" aria-label={`${i.title}, ${count(m.views)} views`} onClick={() => (made && i.videoId ? onOpen(i.videoId) : void h.openUrl(`https://youtu.be/${i.youtubeId}`))}>
        {local && i.format === 'short' ? <video ref={video} src={`${local}final.mp4#t=1`} muted loop playsInline preload="metadata" /> : picture && !broken ? <img src={picture} alt="" loading="lazy" onError={() => setBroken(true)} /> : <span className="post-blank"><Icon name="play" /></span>}
        <span className="post-length">{length(i.seconds)}</span>
        {top && <span className="post-top">Top post</span>}
      </button>
      <div className="post-text"><b>{i.title}</b><span>{count(m.views)} views, {ago(i.publishedAt)}</span></div>
      <div className="insight" aria-hidden={!near}>
        <div className="insight-head">
          {i.score !== null && <Score value={i.score} />}
          <div><strong>{count(m.views)}</strong><span>views{i.timesUsual !== null ? `, ${times(i.timesUsual)} your usual` : ''}</span></div>
        </div>
        <Growth log={i.history} />
        <dl>{facts.filter(([, v]) => v !== null).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        <div className="insight-foot"><Button tabIndex={near ? 0 : -1} onClick={() => h.openUrl(`https://youtu.be/${i.youtubeId}`)}>Watch</Button><Button kind="quiet" tabIndex={near ? 0 : -1} onClick={() => h.openUrl(`https://studio.youtube.com/video/${i.youtubeId}/analytics`)}>Studio</Button><button type="button" className="icon-button delete" aria-label={`Delete ${i.title}`} title="Delete from YouTube" tabIndex={near ? 0 : -1} onClick={onDelete}><Icon name="trash" /></button></div>
      </div>
    </li>
  );
}

function Score({ value }: { value: number }) {
  return (
    <span className="score" role="img" aria-label={`Hydrogen score ${value} of 100`} title="Hydrogen's own score, compared with your other posts">
      <svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19" /><circle cx="22" cy="22" r="19" pathLength="100" className="score-arc" style={{ '--score': value } as CSSProperties} /></svg><b>{value}</b>
    </span>
  );
}

function Growth({ log }: { log: { at: number; views: number }[] }) {
  if (log.length < 3) return null;
  const a = log[0].at, z = log.at(-1)!.at, low = log[0].views, high = Math.max(...log.map((l) => l.views), low + 1);
  const d = log.map((l, i) => `${i ? 'L' : 'M'}${(((l.at - a) / Math.max(1, z - a)) * 200).toFixed(1)} ${(38 - ((l.views - low) / (high - low)) * 34).toFixed(1)}`).join('');
  return <figure className="growth"><svg viewBox="0 0 200 40" preserveAspectRatio="none" role="img" aria-label={`Views went from ${count(low)} to ${count(high)}`}><path d={`${d}V40H0Z`} className="area" /><path d={d} className="line" vectorEffect="non-scaling-stroke" /></svg><figcaption>Views since {ago(a)}</figcaption></figure>;
}
