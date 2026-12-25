import { useState, type ReactNode } from 'react';
import type { MediaFile, Order, Snapshot, VideoWithMetrics } from '../../shared/types';
import { notNeeded, PICTURE_PROGRAMS } from '../../shared/types';
import { CallLog, Computer, Services } from './Advanced';
import { h, useAction } from './bridge';
import { ChannelTabs } from './Channels';
import { took } from './format';
import { Footage } from './Footage';
import { Steps } from './Steps';
import { Button, Choices, Icon, Mark, Problem, Row, Switch } from './ui';
import { Web } from './Web';
import { Frame, Pages, ToolList } from './Wizard';

// One video without a channel: the questions, the making, and the review.

interface StepProps { s: Snapshot; order: Order; next: () => void }

const SHAPES: { value: Order['format']; label: string }[] = [{ value: 'video', label: 'Wide' }, { value: 'short', label: 'Upright' }];
const LENGTHS: Record<Order['format'], { value: number | null; label: string }[]> = {
  video: [{ value: null, label: 'Automatic' }, { value: 30, label: '30 s' }, { value: 60, label: '1 min' }, { value: 120, label: '2 min' }, { value: 300, label: '5 min' }, { value: 600, label: '10 min' }],
  short: [{ value: null, label: 'Automatic' }, { value: 15, label: '15 s' }, { value: 30, label: '30 s' }, { value: 60, label: '1 min' }, { value: 90, label: '90 s' }],
};
const PROGRAMS: Record<string, string> = {
  blender: 'Anything with depth: 3D scenes, light, a moving camera.', ytdlp: 'Downloads real footage: videos you linked, and what Claude finds.', effectcraft: 'Words, numbers, charts, maps, and your pictures and clips in motion.', anicraft: 'Drawn characters and cartoons.',
  soundcraft: 'Music and the mix.', photocraft: 'The preview picture.', filmcraft: 'The editing table. The narrator\'s voice comes from it too, and stays when this is off.',
};

const lasts = (seconds: number) => (seconds < 60 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')} min`);
const about = (m: MediaFile) => [{ picture: 'Picture', video: 'Clip', sound: 'Sound' }[m.kind], m.seconds !== null && lasts(m.seconds), m.width && `${m.width} x ${m.height}`].filter(Boolean).join(', ');

function MediaList({ tab, media, onRemove }: { tab: string; media: MediaFile[]; onRemove?: (file: string) => void }) {
  return <ul className="media-list">{media.map((m) => (
    <li key={m.file}><span className="media-small">{m.kind !== 'sound' && <img src={`media://${tab}/${m.file}`} alt="" onError={(e) => { e.currentTarget.hidden = true; }} />}<Icon name={m.kind === 'video' ? 'film' : m.kind} /></span>
      <div><b title={m.file}>{m.file}</b><span>{about(m)}</span></div>
      {onRemove && <button type="button" className="icon-button" aria-label={`Remove ${m.file}`} onClick={() => onRemove(m.file)}><Icon name="close" /></button>}</li>
  ))}</ul>;
}

function AboutStep({ order, next }: StepProps) {
  const [text, setText] = useState(order.about);
  const a = useAction();
  return (
    <Frame title="What should the video be about?" lead="Say it in your own words. The more you say, the closer it gets: what happens, who it is for, the mood, what must not be missing. You can paste links to videos it should use, if you have the right to use them."
      action={<Button kind="main" busy={a.busy} disabled={text.trim().length < 10} onClick={async () => { if (await a.run(() => h.singleOrder({ about: text }))) next(); }}>Continue</Button>}>
      <textarea className="about" autoFocus rows={8} maxLength={4000} aria-label="What the video is about" placeholder="A birthday video for my sister. She loves space, so a little rocket flies past the planets and each one tells her something nice." value={text} onChange={(e) => setText(e.target.value)} />
      <Problem text={a.error} />
    </Frame>
  );
}

function MediaStep({ s, order, next }: StepProps) {
  const [use, setUse] = useState(order.use);
  const add = useAction();
  const a = useAction();
  return (
    <Frame title="Should it use anything of yours?" lead="Pictures, clips, music or a recording. Hydrogen works with copies, so your files stay as they are."
      action={<Button kind="main" busy={a.busy} disabled={add.busy} onClick={async () => { if (await a.run(() => h.singleOrder({ use }))) next(); }}>{order.media.length ? 'Continue' : 'Continue without files'}</Button>}>
      {order.media.length > 0 && <MediaList tab={s.channelId} media={order.media} onRemove={(f) => void add.run(() => h.singleMediaRemove(f))} />}
      <Button busy={add.busy} onClick={() => add.run(h.singleMedia)}><Icon name="plus" />{add.busy ? 'Adding' : order.media.length ? 'Add more' : 'Add files'}</Button>
      <Problem text={add.error || a.error} />
      {order.media.length > 0 && <label className="field"><span>How should they be used?</span><textarea rows={3} maxLength={2000} placeholder="Start with the beach picture, and play the song from the second half on. Leave this empty and Claude decides." value={use} onChange={(e) => setUse(e.target.value)} /></label>}
    </Frame>
  );
}

function ShapeStep({ order, next }: StepProps) {
  const set = (p: Partial<Order>) => void h.singleOrder(p);
  return (
    <Frame title="Shape, length and voice" action={<Button kind="main" onClick={next}>Continue</Button>}>
      <div className="rows">
        <Row title="Shape" note={order.format === 'video' ? 'For computers, TVs and YouTube.' : 'For phones: Shorts, Reels, TikTok and stories.'}><Choices label="Shape" value={order.format} options={SHAPES} onChange={(format) => set({ format })} /></Row>
        <Row title="Length"><Choices label="Length" value={order.seconds} options={LENGTHS[order.format]} onChange={(seconds) => set({ seconds })} /></Row>
        <Row title="Narrator" note={order.narration ? 'A voice tells the story.' : 'Only pictures, music and sound.'}><Switch label="Narrator" on={order.narration} onChange={(narration) => set({ narration })} /></Row>
      </div>
    </Frame>
  );
}

function ProgramStep({ s, order, next }: StepProps) {
  // Kept here too, so that a second click right after the first does not undo it.
  const [without, setWithout] = useState(order.without);
  const off = new Set(without);
  const none = PICTURE_PROGRAMS.every((id) => off.has(id));
  const turn = (id: string, on: boolean) => { const list = on ? without.filter((x) => x !== id) : [...without, id]; setWithout(list); void h.singleOrder({ without: list }); };
  return (
    <Frame title="Which programs may work on it?" lead="Claude picks the best one for each scene. Turn off what you do not want used." action={<Button kind="main" disabled={none} onClick={next}>Continue</Button>}>
      <div className="rows">{s.tools.map((t) => <Row key={t.id} title={t.name} note={PROGRAMS[t.id]}><Switch label={t.name} on={!off.has(t.id)} onChange={(on) => turn(t.id, on)} /></Row>)}</div>
      {!off.has('ytdlp') && s.tools.some((t) => t.id === 'ytdlp') && <><h3>Which real footage?</h3><Footage s={s.settings} single /></>}
      {none && <p className="problem" role="alert">Leave Blender, EffectCraft or AniCraft on. One of them has to make the pictures.</p>}
    </Frame>
  );
}

function Facts({ s, order }: { s: Snapshot; order: Order }) {
  const left = s.tools.filter((t) => order.without.includes(t.id)).map((t) => t.name);
  return <dl className="order-facts">
    <div><dt>Shape</dt><dd>{SHAPES.find((x) => x.value === order.format)!.label}</dd></div>
    <div><dt>Length</dt><dd>{order.seconds === null ? 'Automatic' : lasts(order.seconds)}</dd></div>
    <div><dt>Narrator</dt><dd>{order.narration ? 'Yes' : 'No'}</dd></div>
    {left.length > 0 && <div><dt>Not used</dt><dd>{left.join(', ')}</dd></div>}
  </dl>;
}

function StartStep({ s, order }: StepProps) {
  const a = useAction();
  const [failed, setFailed] = useState(false);
  const skip = notNeeded(order);
  const missing = s.tools.filter((t) => t.state !== 'ready' && !skip.includes(t.id));
  const begin = () => a.run(async () => {
    if (missing.length) { const r = await h.installStudio(); if (r.failed.length) { setFailed(true); return; } }
    await h.singleStart();
  });
  return (
    <Frame title="Ready to make it" lead={missing.length ? 'Hydrogen downloads the programs that are still missing from their official sites, and starts.' : 'It can take a few hours. You can close the window, and Hydrogen tells you when it is done.'}
      action={<div className="stack"><Button kind="main" busy={a.busy} onClick={begin}>{a.busy ? 'Getting ready' : missing.length ? 'Install and start' : 'Make the video'}</Button>
        {failed && !a.busy && <button type="button" className="link" onClick={() => a.run(h.singleStart)}>Start without the rest</button>}</div>}>
      <p className="order-about">{order.about}</p>
      <Facts s={s} order={order} />
      {order.media.length > 0 && <MediaList tab={s.channelId} media={order.media} />}
      {missing.length > 0 && <ToolList tools={missing} />}
      <Problem text={a.error} />
    </Frame>
  );
}

const STEPS = [AboutStep, MediaStep, ShapeStep, ProgramStep, StartStep];

export function SingleWizard({ s, order }: { s: Snapshot; order: Order }) {
  const at = Math.min(s.settings.wizardStep, STEPS.length - 1);
  const go = (n: number) => void h.settings({ wizardStep: n });
  const Step = STEPS[at];
  return <>
    <header className="top"><Mark size={26} /><ChannelTabs channels={s.channels} at={s.channelId} /><Button kind="quiet" onClick={() => h.singleRemove(s.channelId)}>Cancel this video</Button></header>
    <Pages at={at} count={STEPS.length} go={go}><Step s={s} order={order} next={() => go(at + 1)} /></Pages>
  </>;
}

/** The finished video: watch it, take it, or say what should change. */
function Result({ s, video: v }: { s: Snapshot; video: VideoWithMetrics }) {
  const a = useAction();
  const [change, setChange] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [version] = useState(v.updatedAt); // A download touches the video too, and must not start it over.
  const save = () => a.run(async () => { const to = await h.download(v.id); if (to) setSaved(to); });
  return (
    <section className="panel result" aria-label="Your video">
      <div className={`review ${v.format}`}>
        <video src={`media://${v.id}/final.mp4?${version}`} poster={v.format === 'video' ? `media://${v.id}/thumbnail.png?${version}` : undefined} controls preload="metadata" />
        <div className="review-side">
          <h1>{v.title}</h1>
          <p className="hint">{v.status === 'finished' ? 'You have it. You can still ask for changes.' : 'It is finished. Watch it, then download it or say what should change.'}{s.progress?.spent ? ` It took ${took(s.progress.spent)} to make.` : ''}</p>
          {change === null ? <div className="review-actions">
            <Button kind="main" busy={a.busy} onClick={save}><Icon name="download" />Download</Button>
            <Button onClick={() => setChange('')}>Ask for a change</Button>
            <Button kind="quiet" onClick={() => h.showFiles(v.id)}>Show files</Button>
          </div> : <form className="stack wide" onSubmit={(e) => { e.preventDefault(); void a.run(() => h.change(v.id, change)); }}>
            <label className="field wide"><span>What should change?</span><textarea autoFocus rows={5} maxLength={4000} value={change} placeholder="Make the ending faster, and the words on screen larger" onChange={(e) => setChange(e.target.value)} /></label>
            <div className="review-actions"><Button type="submit" kind="main" busy={a.busy} disabled={!change.trim()}>Send to Claude</Button><Button kind="quiet" onClick={() => setChange(null)}>Back</Button></div>
          </form>}
          {saved && <p className="ok" role="status"><Icon name="check" /><span>Saved as {saved}</span></p>}
          <Problem text={a.error} />
          {v.details && <details><summary>Description for posting</summary><p>{v.details.description}</p></details>}
        </div>
      </div>
      {s.progress && <Steps progress={s.progress} deep={s.settings.view === 'advanced'} />}
    </section>
  );
}

function GivenUp({ video: v }: { video: VideoWithMetrics }) {
  const a = useAction();
  return <section className="panel now"><div className="now-row"><Mark size={64} /><div className="now-text"><h1>This video did not work out</h1><p>{v.error}</p><Problem text={a.error} /></div><Button kind="main" busy={a.busy} onClick={() => a.run(() => h.singleRetry(v.id))}>Try again</Button></div></section>;
}

/** What was ordered, for comparison, and the way to get rid of it all. */
function Ordered({ s, order }: { s: Snapshot; order: Order }) {
  const [sure, setSure] = useState(false);
  const a = useAction();
  return (
    <aside className="panel ordered" aria-label="What you ordered">
      <h2>What you ordered</h2>
      <p className="order-about">{order.about}</p>
      <Facts s={s} order={order} />
      {order.media.length > 0 && <><MediaList tab={s.channelId} media={order.media} />{order.use && <p className="hint">{order.use}</p>}</>}
      <div className="ordered-end">
        {sure ? <><p className="hint">The video and all its files are deleted from Hydrogen. A copy you downloaded stays.</p><div className="review-actions"><Button kind="danger" busy={a.busy} onClick={() => a.run(() => h.singleRemove(s.channelId))}>Delete for good</Button><Button kind="quiet" onClick={() => setSure(false)}>Keep it</Button></div></>
          : <Button kind="quiet" onClick={() => setSure(true)}><Icon name="trash" />Delete this video</Button>}
        <Problem text={a.error} />
      </div>
    </aside>
  );
}

/** The page of one single video, from the first plan to the download. */
export function SingleMain({ s, order, now }: { s: Snapshot; order: Order; now: ReactNode }) {
  const v = s.videos[0];
  const { view } = s.settings;
  return (
    <main className={`dash ${view}`}>
      <div className="dash-main">
        {v && (v.status === 'awaiting_approval' || v.status === 'finished') ? <Result s={s} video={v} /> : v?.status === 'failed' ? <GivenUp video={v} /> : now}
        {view === 'advanced' && <><Web live={s.live} channels={s.channels} progress={s.progress} /><div className="pair"><CallLog s={s} /><Services s={s} /></div><Computer s={s} /></>}
      </div>
      <Ordered s={s} order={order} />
    </main>
  );
}
