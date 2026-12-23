import { useEffect, useState } from 'react';
import type { Metrics, Snapshot, Video } from '../../shared/types';
import { h, useAction } from './bridge';
import { ago, count, money, when } from './format';
import { ConnectYouTube, GoogleKey } from './GoogleKey';
import { ACCENTS, LANGUAGES, THEMES } from './options';
import { Rhythm } from './Rhythm';
import { Button, Choices, Problem, Row, Sheet, Switch } from './ui';

export function VideoSheet({ video: v, onClose }: { video: Video & { metrics: Metrics | null }; onClose: () => void }) {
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
            {v.critique && <><h3>Hermes on the animation: {v.critique.score}/10</h3><ul className="lessons">{v.critique.improvements.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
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

export function SettingsSheet({ s, onClose }: { s: Snapshot; onClose: () => void }) {
  const claude = useAction();
  const yt = useAction();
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
      <h3>Channel</h3>
      <label className="field"><span>What it is about</span><textarea rows={4} value={about} onChange={(e) => setAbout(e.target.value)} /></label>
      <Rhythm s={s.settings} />
      <h3>Connections</h3>
      <div className="rows">
        <Row title="Claude and Hermes" note={s.claude.signedIn ? `Signed in${s.claude.email ? ` as ${s.claude.email}` : ''}` : 'Signed out'}>
          {s.claude.signedIn ? <Button kind="quiet" onClick={() => h.link('claude-usage')}>See usage</Button> : <Button kind="main" busy={claude.busy} onClick={() => claude.run(h.claudeSignIn)}>Sign in with Claude</Button>}
        </Row>
        <Problem text={claude.error} />
        <Row title="YouTube" note={lost ? 'Not connected' : s.youtube.channel?.title}>
          {!lost && <Button kind="quiet" busy={yt.busy} onClick={() => yt.run(h.youtubeDisconnect)}>Disconnect</Button>}
        </Row>
        {lost && (s.youtube.hasClient ? <ConnectYouTube /> : <GoogleKey />)}
        <Problem text={yt.error} />
      </div>
      <h3>Studio</h3>
      <div className="rows">
        <Row title="Animator" note="Opus makes better videos. Sonnet uses less of your Claude plan."><Choices label="Animator" value={s.settings.model} options={[{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }]} onChange={(model) => set({ model })} /></Row>
        <Row title="Hardware acceleration" note={!s.settings.hardwareAcceleration ? 'Off. Everything runs on the processor. The app window changes after a restart.' : s.hardware ? `Rendering: ${s.hardware.renderer}. Encoding: ${s.hardware.encoderName}.` : 'Checking your graphics card'}>
          <Switch label="Hardware acceleration" on={s.settings.hardwareAcceleration} onChange={(hardwareAcceleration) => set({ hardwareAcceleration })} />
        </Row>
        <Row title="Start with Windows"><Switch label="Start with Windows" on={s.settings.launchAtLogin} onChange={(launchAtLogin) => set({ launchAtLogin })} /></Row>
        {s.tools.some((t) => t.state !== 'ready') && <Row title="Missing apps" note={s.tools.filter((t) => t.state !== 'ready').map((t) => t.name).join(', ')}><Button busy={s.tools.some((t) => t.state === 'installing')} onClick={() => h.installStudio()}>Install</Button></Row>}
      </div>
      <h3>Look</h3>
      <div className="rows">
        <Row title="Color"><div className="swatches small" role="radiogroup" aria-label="Color">{ACCENTS.map((a) => <button key={a.value} type="button" role="radio" aria-checked={s.settings.accent === a.value} aria-label={a.label} data-accent={a.value} onClick={() => set({ accent: a.value })}><i /></button>)}</div></Row>
        <Row title="Appearance"><Choices label="Appearance" value={s.settings.theme} options={THEMES} onChange={(theme) => set({ theme })} /></Row>
        <Row title="Language"><Choices label="Language" value={s.settings.language} options={LANGUAGES} onChange={(language) => set({ language })} /></Row>
      </div>
    </Sheet>
  );
}
