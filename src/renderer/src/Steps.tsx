import { useState, type CSSProperties } from 'react';
import type { CrewMember, VideoProgress, VideoStep } from '../../shared/types';
import { clock, left, when } from './format';
import { Icon } from './ui';

const WHO = { hermes: 'Hermes', claude: 'Claude', hydrogen: 'Hydrogen', you: 'You' };

/** How far the whole video is. */
export function Overall({ progress: p }: { progress: VideoProgress }) {
  return <div className="overall" role="progressbar" aria-label="Whole video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent}>
    <b>{p.percent}<small>%</small></b>
    <span className="eta" title={p.left ? `Finished ${when(Date.now() + p.left)}, if nothing gets in the way` : undefined}>{p.left ? `about ${left(p.left)} left` : p.videoId === null ? 'estimated' : p.steps.some((x) => x.id === 'approval' && x.state === 'active') ? 'done, estimated' : 'working out the time left'}</span>
  </div>;
}

const value = (s: VideoStep) => s.id === 'approval' && s.state !== 'done' ? (s.state === 'active' ? 'Your turn' : '') : `${s.percent}%`;

const ROLES: Record<CrewMember['role'], string> = { supervisor: 'Reports to Hermes', voice: 'Narration', model: 'Model', scene: 'Scene', sound: 'Music and mix', thumbnail: 'Picture' };
const STATES: Record<CrewMember['state'], string> = { waiting: 'waiting', working: 'working', ready: 'being checked', done: 'finished', missing: 'taken over' };

/** The supervisor, and below it everyone who reports to it. */
function Crew({ crew }: { crew: CrewMember[] }) {
  const [lead, ...team] = crew;
  const card = (m: CrewMember) => <><i className="crew-dot" /><b>{m.name}</b><small>{ROLES[m.role]}</small><span title={m.text}>{m.text}</span></>;
  return (
    <section className="crew" aria-label="Team">
      <div className="crew-card lead" data-state="working">{card(lead)}</div>
      <ul>{team.map((m) => <li key={m.id} className="crew-card" data-state={m.state} aria-label={`${m.name}, ${STATES[m.state]}`}>{card(m)}</li>)}</ul>
    </section>
  );
}

/** The video's way from idea to upload, with who is on each step and how far it is. */
export function Steps({ progress, deep = false }: { progress: VideoProgress; deep?: boolean }) {
  const [picked, setPicked] = useState<string | null>(null);
  const shown = progress.steps.find((s) => s.id === picked) ?? progress.steps.find((s) => s.state === 'active');
  return (
    <div className="steps">
      <ol>
        {progress.steps.map((s) => {
          const inner = <>
            <span className="step-bar"><i style={{ '--done': s.percent / 100 } as CSSProperties} /></span>
            <span className="step-name">{s.state === 'done' && <Icon name="check" />}{s.name}</span>
            <b className="step-value">{value(s)}</b><span className="step-who">{WHO[s.who]}</span>
          </>;
          const label = `${s.name}, ${WHO[s.who]}, ${s.estimate ? 'about ' : ''}${value(s) || 'waiting'}`;
          return <li key={s.id} data-state={s.state} aria-current={s.state === 'active' ? 'step' : undefined} title={s.detail || undefined}>
            {deep ? <button type="button" aria-pressed={shown?.id === s.id} aria-label={label} onClick={() => setPicked(s.id)}>{inner}</button> : <div aria-label={label} role="group">{inner}</div>}</li>;
        })}
      </ol>
      {deep && progress.crew.length > 0 && <Crew crew={progress.crew} />}
      {deep && shown && (
        <div className="step-more" key={shown.id}>
          <p><b>{shown.name}</b>{shown.detail && <span>{shown.detail}</span>}<span>{shown.estimate ? 'Estimated' : shown.state === 'done' ? 'Finished' : shown.percent ? 'Counted' : 'Not started'}</span></p>
          {shown.log.length > 0 && <ul>{shown.log.map((l, i) => <li key={i}><time>{clock(l.at)}</time>{l.text}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}
