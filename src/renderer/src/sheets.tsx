import { useState } from 'react';
import type { Metrics, Video, VideoProgress } from '../../shared/types';
import { pointText } from '../../shared/types';
import { h, useAction } from './bridge';
import { ago, count, money, when } from './format';
import { Overall, Steps } from './Steps';
import { Button, Problem, Sheet } from './ui';

export function VideoSheet({ video: v, progress, onClose }: { video: Video & { metrics: Metrics | null }; progress: VideoProgress | null; onClose: () => void }) {
  const a = useAction();
  const [title, setTitle] = useState(v.details?.title ?? v.title);
  const [description, setDescription] = useState(v.details?.description ?? '');
  const [change, setChange] = useState<string | null>(null);
  const [drop, setDrop] = useState(false);
  const waiting = v.status === 'awaiting_approval';
  const finished = ['awaiting_approval', 'publishing', 'scheduled', 'published'].includes(v.status);
  const then = async (work: () => Promise<unknown>) => { if (await a.run(work)) onClose(); };
  const m = v.metrics;
  return (
    <Sheet title={waiting ? 'Ready for you' : v.title} wide onClose={onClose}>
      {progress && !waiting && <div className="sheet-progress"><Overall progress={progress} /><Steps progress={progress} /></div>}
      <div className={`review ${v.format}`}>
        {finished ? <video src={`media://${v.id}/final.mp4`} poster={v.format === 'video' ? `media://${v.id}/thumbnail.png` : undefined} controls preload="metadata" /> : (
          <div className="brief"><p>{v.brief.premise}</p><ul>{v.brief.beats.map((b, i) => <li key={i}>{b}</li>)}</ul></div>
        )}
        <div className="review-side">
          {waiting ? <>
            <label className="field"><span>Title</span><input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="field"><span>Description</span><textarea rows={6} value={description} maxLength={5000} onChange={(e) => setDescription(e.target.value)} /></label>
            {change !== null && <label className="field"><span>What should change?</span><textarea autoFocus rows={3} value={change} placeholder="Make the ending faster" onChange={(e) => setChange(e.target.value)} /></label>}
            <div className="review-actions">
              {change === null ? <>
                <Button kind="main" busy={a.busy} onClick={() => then(() => h.approve(v.id, title, description))}>Approve and publish</Button>
                <Button onClick={() => setChange('')}>Ask for a change</Button>
                {drop ? <Button kind="danger" onClick={() => then(() => h.discard(v.id))}>Discard for good</Button> : <Button kind="quiet" onClick={() => setDrop(true)}>Discard</Button>}
              </> : <>
                <Button kind="main" busy={a.busy} disabled={!change.trim()} onClick={() => then(() => h.change(v.id, change))}>Send to Claude</Button>
                <Button kind="quiet" onClick={() => setChange(null)}>Back</Button>
              </>}
            </div>
          </> : <>
            <p className="hint">{v.status === 'published' ? `Published ${ago(v.publishedAt!)}` : v.status === 'scheduled' ? `Goes out ${when(v.publishAt!)}` : v.status === 'failed' ? `Given up. ${v.error ?? ''}` : 'Still being made'}</p>
            {m && <dl className="facts">
              <div><dt>Views</dt><dd>{count(m.views)}</dd></div>
              {m.averageViewPercentage !== undefined && <div><dt>Watched</dt><dd>{Math.round(m.averageViewPercentage)}%</dd></div>}
              {m.subscribersGained !== undefined && <div><dt>New subscribers</dt><dd>{count(m.subscribersGained)}</dd></div>}
              {m.revenue !== undefined && <div><dt>Revenue</dt><dd>{money(m.revenue)}</dd></div>}
            </dl>}
            {v.critique && <Rating c={v.critique} />}
            <div className="review-actions">
              {v.youtubeId && <Button kind="main" onClick={() => h.openUrl(v.status === 'published' ? `https://youtu.be/${v.youtubeId}` : `https://studio.youtube.com/video/${v.youtubeId}/edit`)}>{v.status === 'published' ? 'Watch on YouTube' : 'Open in YouTube Studio'}</Button>}
              <Button onClick={() => h.showFiles(v.id)}>Show files</Button>
            </div>
          </>}
          <Problem text={a.error} />
        </div>
      </div>
    </Sheet>
  );
}

/** Hermes' honest rating for Claude. Every remark shows what it rests on. */
function Rating({ c }: { c: NonNullable<Video['critique']> }) {
  const list = (title: string, points: typeof c.strengths) => points.length > 0 && <><h4>{title}</h4><ul className="lessons">{points.map((x, i) => <li key={i}>{pointText(x)}{typeof x !== 'string' && x.proof && <span className="evidence">{x.proof}</span>}</li>)}</ul></>;
  return <div className="rating"><h3>Hermes' rating: {c.score}/10</h3><p className="hint">{c.basis === 'results' ? 'From how viewers reacted.' : 'From the finished frames. Rated again when YouTube has numbers.'}</p>{list('Done well', c.strengths)}{list('Not done well', c.improvements)}</div>;
}
