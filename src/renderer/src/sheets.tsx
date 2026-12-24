import { useEffect, useState } from 'react';
import type { Accent, Metrics, Snapshot, UpdateStatus, Video, VideoProgress } from '../../shared/types';
import { pointText } from '../../shared/types';
import { AiSettings } from './Ai';
import { Backdrop } from './Backdrop';
import { h, useAction } from './bridge';
import { ago, count, money, when } from './format';
import { ConnectYouTube, GoogleKey } from './GoogleKey';
import { ACCENTS, BACKGROUNDS, GRADIENTS, LANGUAGES, THEMES } from './options';
import { MessageKinds, MessagesSetup, messagesOn } from './Messages';
import { Rhythm } from './Rhythm';
import { Overall, Steps } from './Steps';
import { Button, Choices, Problem, Row, Sheet, Switch } from './ui';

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

function Swatches({ label, list, value }: { label: string; list: { value: Accent; label: string }[]; value: Accent }) {
  return <div className="swatches small" role="radiogroup" aria-label={label}>{list.map((a) => <button key={a.value} type="button" role="radio" aria-checked={value === a.value} aria-label={a.label} title={a.label} data-accent={a.value} onClick={() => h.settings({ accent: a.value })}><i /></button>)}</div>;
}

function updateLine(u: UpdateStatus): string {
  switch (u.phase) {
    case 'off': return 'This copy does not update itself.';
    case 'checking': return 'Looking for a new version';
    case 'downloading': return `Downloading ${u.next}, ${Math.round(u.progress * 100)}%`;
    case 'ready': return `${u.next} is ready. It installs when nothing is being made and you are not using the app.`;
    case 'error': return u.message;
    default: return u.checkedAt ? `Up to date, checked ${ago(u.checkedAt)}` : 'Not checked yet';
  }
}

export function SettingsSheet({ s, onClose }: { s: Snapshot; onClose: () => void }) {
  const claude = useAction();
  const wake = useAction();
  const yt = useAction();
  const update = useAction();
  const remove = useAction();
  const [sure, setSure] = useState(false);
  const [about, setAbout] = useState(s.settings.about);
  const set = h.settings;
  useEffect(() => { // Saved shortly after typing stops.
    if (about.trim().length < 10 || about === s.settings.about) return;
    const t = setTimeout(() => void set({ about: about.trim() }), 600);
    return () => clearTimeout(t);
  }, [about]);
  const lost = s.youtube.needsReconnect || !s.youtube.connected;
  return (
    <Sheet title="Settings" onClose={onClose}>
      {!s.single && <><h3>{s.channels.length > 1 ? `Channel: ${s.youtube.channel?.title ?? 'not connected'}` : 'Channel'}</h3>
      <label className="field"><span>What it is about</span><textarea rows={4} value={about} onChange={(e) => setAbout(e.target.value)} /></label>
      <Rhythm s={s.settings} />
      {s.channels.filter((c) => !c.single).length > 1 && <div className="rows"><Row title="Remove this channel" note={sure ? 'It stops here and is signed out. Nothing on YouTube changes. Connect it again later and Hermes still remembers it.' : undefined}>
        {sure ? <Button kind="danger" busy={remove.busy} onClick={async () => { if (await remove.run(() => h.channelRemove(s.channelId))) onClose(); }}>Remove</Button> : <Button kind="quiet" onClick={() => setSure(true)}>Remove</Button>}
      </Row><Problem text={remove.error} /></div>}</>}
      <h3>AI</h3>
      <AiSettings s={s} claude={<>
        <Row title="Claude plan" note={s.claude.signedIn ? `Signed in${s.claude.email ? ` as ${s.claude.email}` : ''}` : 'Signed out'}>
          {s.claude.signedIn ? <Button kind="quiet" onClick={() => h.link('claude-usage')}>See usage</Button> : <Button kind="main" busy={claude.busy} onClick={() => claude.run(h.claudeSignIn)}>Sign in with Claude</Button>}
        </Row>
        <Problem text={claude.error} />
      </>} />
      <h3>Messages</h3>
      <MessagesSetup s={s} />
      {messagesOn(s) && <MessageKinds s={s} />}
      <h3>Power</h3>
      <div className="rows">
        <Row title="Sleep when everything is done" note={s.power.problem ?? 'The computer wakes for the next piece of work. It never sleeps while you or another program use it. The power button at the top does the same.'}>
          <Switch label="Sleep when everything is done" on={s.settings.powerControl} onChange={(powerControl) => set({ powerControl })} />
        </Row>
        {s.power.wakeBlocked && <Row title="Windows may not wake up by itself" note="Hydrogen will not put the computer to sleep until this is allowed."><Button busy={wake.busy} onClick={() => wake.run(h.powerAllowWake)}>Allow</Button></Row>}
        <Problem text={wake.error} />
        {s.settings.fallback && <Row title="Stay awake for the backup" note={s.settings.backupKeepsAwake ? 'At the limit, the backup works on, with simpler videos.' : 'At the limit, the computer sleeps until the first AI can go on.'}>
          <Switch label="Stay awake for the backup" on={s.settings.backupKeepsAwake} onChange={(backupKeepsAwake) => set({ backupKeepsAwake })} />
        </Row>}
      </div>
      {!s.single && <><h3>Connections</h3>
      <div className="rows">
        <Row title="YouTube" note={lost ? 'Not connected' : s.youtube.channel?.title}>
          {!lost && <Button kind="quiet" busy={yt.busy} onClick={() => yt.run(h.youtubeDisconnect)}>Disconnect</Button>}
        </Row>
        {lost && (s.youtube.hasClient ? <ConnectYouTube /> : <GoogleKey />)}
        <Problem text={yt.error} />
      </div></>}
      <h3>Studio</h3>
      <div className="rows">
        <Row title="Hardware acceleration" note={!s.settings.hardwareAcceleration ? 'Off. Everything runs on the processor. The app window changes after a restart.' : s.hardware ? `Rendering: ${s.hardware.renderer}. Encoding: ${s.hardware.encoderName}.` : 'Checking your graphics card'}>
          <Switch label="Hardware acceleration" on={s.settings.hardwareAcceleration} onChange={(hardwareAcceleration) => set({ hardwareAcceleration })} />
        </Row>
        <Row title="Start with Windows"><Switch label="Start with Windows" on={s.settings.launchAtLogin} onChange={(launchAtLogin) => set({ launchAtLogin })} /></Row>
        {s.tools.some((t) => t.state !== 'ready') && <Row title="Missing apps" note={s.tools.filter((t) => t.state !== 'ready').map((t) => t.name).join(', ')}><Button busy={s.tools.some((t) => t.state === 'installing')} onClick={() => h.installStudio()}>Install</Button></Row>}
      </div>
      <h3>Look</h3>
      <div className="rows">
        <Row title="Color"><Swatches label="Color" list={ACCENTS} value={s.settings.accent} /></Row>
        <Row title="Gradient"><Swatches label="Gradient" list={GRADIENTS} value={s.settings.accent} /></Row>
        <Row title="Appearance"><Choices label="Appearance" value={s.settings.theme} options={THEMES} onChange={(theme) => set({ theme })} /></Row>
        <Row title="Language"><Choices label="Language" value={s.settings.language} options={LANGUAGES} onChange={(language) => set({ language })} /></Row>
      </div>
      <h3>Background</h3>
      <div className="backgrounds" role="radiogroup" aria-label="Background">{BACKGROUNDS.map((b) => (
        <button key={b.value} type="button" role="radio" aria-checked={s.settings.background === b.value} onClick={() => set({ background: b.value })}><span className="preview"><Backdrop kind={b.value} /></span><b>{b.label}</b><span>{b.moving ? 'Moving' : 'Still'}</span></button>
      ))}</div>
      <h3>Updates</h3>
      <div className="rows">
        <Row title={`Hydrogen ${s.update.version}`} note={updateLine(s.update)}>
          {s.update.phase === 'ready' ? <Button kind="main" onClick={() => h.updateInstall()}>Restart and update</Button>
            : s.update.phase !== 'off' && <Button kind="quiet" busy={update.busy || s.update.phase === 'checking' || s.update.phase === 'downloading'} onClick={() => update.run(h.updateCheck)}>Check now</Button>}
        </Row>
        <Row title="Update automatically"><Switch label="Update automatically" on={s.settings.autoUpdate} onChange={(autoUpdate) => set({ autoUpdate })} /></Row>
        <Problem text={update.error} />
      </div>
    </Sheet>
  );
}
