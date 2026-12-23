import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Snapshot, Video, VideoWithMetrics } from '../../shared/types';
import { lessMotion } from './Backdrop';
import { h } from './bridge';
import { ago, count, when } from './format';
import { Choices, Mark } from './ui';

const line = (v: Video) => v.status === 'published' ? `Published ${ago(v.publishedAt!)}` : v.status === 'scheduled' ? `Goes out ${when(v.publishAt!)}` : v.status === 'awaiting_approval' ? 'Waiting for you' : 'Uploading';

/** The newest or most watched Short, floating in a frame with light running around it. */
export function Showcase({ s, onOpen }: { s: Snapshot; onOpen: (id: string) => void }) {
  const pick = s.settings.showcase;
  const v = s.showcase[pick];
  const stage = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const move = (e: PointerEvent) => {
    const el = stage.current!;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    el.style.setProperty('--mx', `${x * 100}%`); el.style.setProperty('--my', `${y * 100}%`);
    if (!lessMotion()) { el.style.setProperty('--ry', `${(x - .5) * 22}deg`); el.style.setProperty('--rx', `${(.5 - y) * 16}deg`); }
  };
  const leave = () => { setNear(false); stage.current!.style.setProperty('--ry', '0deg'); stage.current!.style.setProperty('--rx', '0deg'); };
  return (
    <aside className="showcase" aria-label="Showcase">
      <Choices label="Showcase" value={pick} options={[{ value: 'newest', label: 'Newest' }, { value: 'viral', label: 'Most viral' }]} onChange={(showcase) => h.settings({ showcase })} />
      <div className="stage" ref={stage} data-near={near} onPointerEnter={() => setNear(true)} onPointerMove={move} onPointerLeave={leave}>
        <div className="tilt">
          <div className="fly" key={`${pick}-${v?.id ?? 'none'}`}>
            <div className="float">
              <i className="plate far" /><i className="plate" />
              <div className="frame">
                <i className="beam" />
                {v ? <Media v={v} onOpen={() => onOpen(v.id)} /> : (
                  <div className="screen empty"><Mark size={72} moving /><p>{pick === 'viral' ? 'Your most watched Short plays here once views come in.' : 'Your first Short plays here.'}</p></div>
                )}
                <Dots />
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}

function Media({ v, onOpen }: { v: VideoWithMetrics; onOpen: () => void }) {
  const file = (name: string) => `media://${v.id}/${name}`;
  const wide = v.format === 'video';
  return (
    <button type="button" className={`screen ${wide ? 'wide' : ''}`} onClick={onOpen} aria-label={`Open ${v.title}`}>
      {wide && <img src={file('thumbnail.png')} alt="" />}
      <video src={file('final.mp4')} autoPlay={!lessMotion()} muted loop playsInline preload="auto" />
      <span className="screen-text">
        <b>{v.title}</b>
        <span>{line(v)}</span>
        {v.metrics && <span className="screen-facts"><span><strong>{count(v.metrics.views)}</strong> views</span><span><strong>{count(v.metrics.likes)}</strong> likes</span></span>}
      </span>
    </button>
  );
}

const COMETS = 3, TAIL = 9;
/** Lights that chase each other around the frame. */
function Dots() {
  return <div className="dots" aria-hidden="true">{Array.from({ length: COMETS * TAIL }, (_, i) => {
    const comet = Math.floor(i / TAIL), n = i % TAIL;
    return <i key={i} style={{ '--at': `${-(comet / COMETS) * 9 + n * .085}s`, '--fade': (1 - n / TAIL).toFixed(2), '--size': `${(7 - n * .55).toFixed(1)}px` } as CSSProperties} />;
  })}</div>;
}
