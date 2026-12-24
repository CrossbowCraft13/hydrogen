import { useEffect, useRef, useState } from 'react';
import type { ChannelTab, Nudge } from '../../shared/types';
import { NUDGE_LENGTHS, NUDGE_VIDEOS, nudgeLength } from '../../shared/types';
import { h, useAction } from './bridge';
import { ago } from './format';
import { Button, Choices, Icon, Mark, Problem, usePopover } from './ui';

const BUSY = new Set(['planning', 'producing', 'describing', 'publishing', 'learning']);
const DOING: Partial<Record<ChannelTab['phase'], string>> = { planning: 'planning', producing: 'making a video', describing: 'writing a title', publishing: 'uploading', learning: 'learning', paused: 'paused', setup: 'setup not finished' };

/** Every channel, side by side. They all keep working; the one in color is the one on screen. */
export function ChannelTabs({ channels, at }: { channels: ChannelTab[]; at: string }) {
  // The click answers at once, before the app has sent the other channel's data.
  const [chosen, setChosen] = useState(at);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => setChosen(at), [at]);
  useEffect(() => { row.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }, [chosen, channels.length]);
  return (
    <div className="channels">
      <div className="channel-tabs" role="tablist" aria-label="Channels" ref={row}>
        {channels.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={c.id === chosen} className="channel-tab" title={`${c.title}${DOING[c.phase] ? `, ${DOING[c.phase]}` : ''}`}
            onClick={() => { if (c.id !== chosen) { setChosen(c.id); void h.channelSelect(c.id); } }}>
            <span className={`channel-face ${BUSY.has(c.phase) ? 'busy' : ''}`}>{c.single ? <span className="single-face"><Icon name="film" /></span> : c.avatar ? <img src={c.avatar} alt="" /> : <Mark size={26} moving={BUSY.has(c.phase)} />}{c.attention && c.id !== chosen && <i className="badge" />}</span>
            <span className="channel-name">{c.title}</span>{c.percent !== null && <span className="channel-percent">{c.percent}%</span>}
          </button>
        ))}
      </div>
      <AddButton />
    </div>
  );
}

/** A further channel, or one video that needs no channel at all. */
function AddButton() {
  const { open, setOpen, box } = usePopover();
  const a = useAction();
  const add = async (what: () => Promise<void>) => { if (await a.run(what)) setOpen(false); };
  return (
    <div className="pop-anchor" ref={box}>
      <button type="button" className="icon-button add" aria-label="Add" title="Add a channel or a single video" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="plus" /></button>
      {open && (
        <div className="popover add-box" role="region" aria-label="Add">
          <button type="button" disabled={a.busy} onClick={() => add(h.singleAdd)}><Icon name="film" /><span><b>Make a single video</b><small>Say what you want, download the result. No channel needed.</small></span></button>
          <button type="button" disabled={a.busy} onClick={() => add(h.channelAdd)}><Icon name="grid" /><span><b>Connect a channel</b><small>Hydrogen runs it next to the others.</small></span></button>
          <Problem text={a.error} />
        </div>
      )}
    </div>
  );
}

function used(n: Nudge) {
  const all = nudgeLength(n);
  if (all === null) return n.videoIds.length ? `For the whole channel, used ${n.videoIds.length} ${n.videoIds.length === 1 ? 'time' : 'times'}` : 'For the whole channel, from the next plan on';
  return n.videoIds.length ? `Used for ${n.videoIds.length} of ${all} videos` : `Waiting for the next plan, sent ${ago(n.at)}`;
}

/** Sends Hermes an idea for what comes next. */
export function NudgeButton({ nudges }: { nudges: Nudge[] }) {
  const { open, setOpen, box } = usePopover();
  const a = useAction();
  const [text, setText] = useState('');
  const [length, setLength] = useState<number | null>(NUDGE_VIDEOS);
  const [sent, setSent] = useState(false);
  useEffect(() => { if (!sent) return; const t = setTimeout(() => setSent(false), 2600); return () => clearTimeout(t); }, [sent]);
  const send = async () => { if (await a.run(() => h.nudge(text, length))) { setText(''); setSent(true); } };
  return (
    <div className="pop-anchor" ref={box}>
      <button type="button" title="Nudge the next videos" className={`button nudge ${sent ? 'sent' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="nudge" /><span>Nudge</span>{nudges.length > 0 && <b className="count" aria-label={`${nudges.length} active`}>{nudges.length}</b>}</button>
      {open && (
        <div className="popover nudge-box" role="region" aria-label="Nudge">
          <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <label className="field"><span>Nudge the next videos</span>
              <textarea autoFocus rows={3} maxLength={600} placeholder="Try something about jellyfish. Or: use the style of @somechannel" value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && text.trim().length > 2) { e.preventDefault(); void send(); } }} /></label>
            <div className="nudge-length"><span>For</span><Choices label="How long" value={length} options={NUDGE_LENGTHS.map((n) => ({ value: n, label: n === null ? 'Always' : n === 1 ? 'Next one' : String(n) }))} onChange={setLength} /></div>
            <div className="nudge-send"><p className="hint" role="status">{sent ? 'Sent to Hermes.' : length === null ? 'Every video from now on, until you remove it.' : length === 1 ? 'Only the next video that Hermes plans.' : `The next ${length} videos that Hermes plans.`}</p><Button type="submit" kind="main" busy={a.busy} disabled={text.trim().length < 3}>Send</Button></div>
          </form>
          <Problem text={a.error} />
          {nudges.length > 0 && <ul>{nudges.map((n) => (
            <li key={n.id}><div><p>{n.text}</p><span>{used(n)}{n.reference ? ', style looked at' : ''}</span></div>
              <button type="button" className="icon-button" aria-label="Remove this nudge" onClick={() => a.run(() => h.nudgeRemove(n.id))}><Icon name="close" /></button></li>
          ))}</ul>}
        </div>
      )}
    </div>
  );
}
