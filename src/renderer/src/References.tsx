import { useState } from 'react';
import type { Reference, Snapshot } from '../../shared/types';
import { MAX_REFERENCES } from '../../shared/types';
import { h, useAction } from './bridge';
import { Button, Icon, Mark, Problem, usePopover } from './ui';

function state(r: Reference, s: Snapshot): string {
  if (r.feel) return r.feel.looks ? 'Guides every video from the next plan on' : 'Only its titles and length count, because your AI cannot see pictures';
  if (s.engine.phase === 'learning' && s.engine.text.endsWith(` ${r.title}`)) return 'Hydrogen is looking at it now';
  if (r.problem) return `${r.problem.text} Hydrogen tries again later.`;
  if (s.settings.paused) return 'Hydrogen looks at it when you resume';
  return 'Hydrogen looks at it before it plans the next video';
}

/** Other channels whose feel the owner wants for this one. */
export function StyleButton({ s }: { s: Snapshot }) {
  const { open, setOpen, box } = usePopover();
  const a = useAction();
  const [text, setText] = useState('');
  const [missed, setMissed] = useState<string[]>([]);
  const list = s.references;
  const full = list.length >= MAX_REFERENCES;
  const add = () => a.run(async () => {
    setMissed([]);
    const r = await h.referenceAdd(text);
    setMissed(r.missed);
    setText(r.missed.join('\n')); // What did not work stays, to be corrected.
  });
  return (
    <div className="pop-anchor" ref={box}>
      <button type="button" title="Make videos that feel like other channels" className="button style" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="style" /><span>Style</span>{list.length > 0 && <b className="count" aria-label={`${list.length} channels`}>{list.length}</b>}</button>
      {open && (
        <div className="popover nudge-box" role="region" aria-label="Style">
          <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <label className="field"><span>Make my videos feel like these channels</span>
              <textarea autoFocus rows={3} maxLength={2000} disabled={full} placeholder={full ? `${MAX_REFERENCES} channels are the most. Remove one to add another.` : `Paste links or @names, up to ${MAX_REFERENCES} channels`} value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && text.trim()) { e.preventDefault(); if (!a.busy) void add(); } }} /></label>
            <div className="nudge-send"><p className="hint">Hydrogen studies their look, length and titles. It never takes their characters, footage or ideas.</p><Button type="submit" kind="main" busy={a.busy} disabled={full || !text.trim()}>Add</Button></div>
          </form>
          <Problem text={a.error || (missed.length ? `Not found on YouTube: ${missed.join(', ')}` : '')} />
          {list.length > 0 && <ul className="references">{list.map((r) => (
            <li key={r.id}>
              {r.avatar ? <img src={r.avatar} alt="" /> : <Mark size={32} />}
              <div><button type="button" className="link" title="Open on YouTube" onClick={() => h.openUrl(`https://www.youtube.com/channel/${r.id}`)}>{r.title}</button><span>{state(r, s)}</span>
                {r.feel?.looks && <details><summary>What Hydrogen saw</summary><p>{r.feel.looks}</p><p>Usual length: {r.feel.length}</p></details>}</div>
              <button type="button" className="icon-button" aria-label={`Remove ${r.title}`} onClick={() => a.run(() => h.referenceRemove(r.id))}><Icon name="close" /></button>
            </li>
          ))}</ul>}
        </div>
      )}
    </div>
  );
}
