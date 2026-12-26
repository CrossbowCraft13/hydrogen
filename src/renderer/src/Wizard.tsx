import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ProviderView, Snapshot, ToolStatus } from '../../shared/types';
import { Connect, Connected, Model } from './Ai';
import { h, useAction } from './bridge';
import { ChannelTabs } from './Channels';
import { ConnectYouTube, GoogleKey } from './GoogleKey';
import { LANGUAGES } from './options';
import { MessageKinds, messagesOn, MessagesReady, MessagesSetup } from './Messages';
import { fit, fromSvg, readFile } from './pictures';
import { Footage } from './Footage';
import { Rhythm } from './Rhythm';
import { ThemePicker, ThemeRows } from './Themes';
import { Button, Choices, Icon, Mark, Problem, Row, Select, Switch } from './ui';

interface StepProps { s: Snapshot; next: () => void }

export function Wizard({ s }: { s: Snapshot }) {
  const steps = s.extraChannel ? EXTRA_STEPS : STEPS;
  const [leaving, setLeaving] = useState(false);
  const at = Math.min(s.settings.wizardStep, steps.length - 1);
  const go = (n: number) => void h.settings({ wizardStep: n });
  const Step = steps[at];
  return (
    <>
    {s.channels.length > 1 && <header className="top"><Mark size={26} /><ChannelTabs channels={s.channels} at={s.channelId} />
      {s.channels.filter((c) => !c.single).length > 1 && <Button kind="quiet" busy={leaving} onClick={() => { setLeaving(true); void h.channelRemove(s.channelId); }}>Cancel this channel</Button>}</header>}
    <Pages at={at} count={steps.length} go={go}><Step s={s} next={() => go(at + 1)} /></Pages>
    </>
  );
}

/** One question at a time, with the way back and how far it is. */
export function Pages({ at, count, go, children }: { at: number; count: number; go: (n: number) => void; children: ReactNode }) {
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => { heading.current?.focus(); }, [at]);
  return (
    <main className="wizard">
      <div className="wizard-top">
        {at > 0 ? <button type="button" className="icon-button" aria-label="Back" onClick={() => go(at - 1)}><Icon name="back" /></button> : <span />}
        <div className="progress" role="progressbar" aria-label="Setup" aria-valuemin={1} aria-valuemax={count} aria-valuenow={at + 1}><i style={{ transform: `scaleX(${(at + 1) / count})` }} /></div>
        <span />
      </div>
      <div className="step panel" key={at} ref={heading} tabIndex={-1}>{children}</div>
    </main>
  );
}

export function Frame({ title, lead, children, action }: { title: string; lead?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return <><h1>{title}</h1>{lead && <p className="lead">{lead}</p>}<div className="step-body">{children}</div>{action && <div className="step-action">{action}</div>}</>;
}

function Look({ s, next }: StepProps) {
  return (
    <Frame title="Pick your theme" action={<Button kind="main" onClick={next}>Continue</Button>}>
      <ThemePicker s={s.settings} />
      <div className="rows"><ThemeRows s={s.settings} short /></div>
    </Frame>
  );
}

const FREE: ProviderView['kind'][] = ['free', 'local'];
const short = (name: string) => name.replace(/, free models| Gateway/, '');
/** Which AI does the work. The next step connects it. */
function AiStep({ s, next }: StepProps) {
  const now = s.providers.find((p) => p.id === s.settings.provider)!;
  const kind = now.kind === 'subscription' ? 'claude' : FREE.includes(now.kind) ? 'free' : 'key';
  return <Frame title="Choose your AI" lead="It animates your videos, and it thinks for Hermes, who runs the channel. You can change it at any time." action={<Button kind="main" onClick={next}>Continue</Button>}>
    <Choices label="AI" value={kind} onChange={(k) => { if (k !== kind) void h.settings({ provider: k === 'claude' ? 'claude' : k === 'free' ? 'openrouter-free' : 'openai' }); }} options={[
      { value: 'claude', label: 'Your Claude plan, recommended', note: 'Makes the best videos by far. Needs a paid Claude subscription.' },
      { value: 'free', label: 'A free AI', note: 'No subscription. The videos are simpler, and most online ones have a daily limit.' },
      { value: 'key', label: 'Another AI', note: 'OpenAI, DeepSeek, Grok and others, with your own key.' },
    ]} />
  </Frame>;
}

function ConnectStep(p: StepProps) { return p.s.settings.provider === 'claude' ? <ClaudeStep {...p} /> : <OtherAiStep {...p} />; }

function OtherAiStep({ s, next }: StepProps) {
  const a = useAction();
  const p = s.providers.find((x) => x.id === s.settings.provider)!;
  const free = FREE.includes(p.kind);
  const list = s.providers.filter((x) => (free ? FREE.includes(x.kind) : x.kind === 'key' || x.kind === 'custom'));
  const done = p.ready && s.claude.installed && s.hermes.installed;
  const setUp = () => a.run(h.agentsSetUp);
  return (
    <Frame title="Connect your AI" lead="Hydrogen tries it out once and chooses a model that suits the work."
      action={done ? <Button kind="main" onClick={next}>Continue</Button> : p.ready && <Button kind="main" busy={a.busy} onClick={setUp}>{a.busy ? s.claude.installed ? 'Setting up Hermes' : 'Installing Claude Code' : 'Set up Claude Code and Hermes'}</Button>}>
      {free ? <Choices label="Free AI" value={p.id} options={list.map((x) => ({ value: x.id, label: short(x.name) }))} onChange={(provider) => h.settings({ provider })} />
        : <Select label="AI" value={p.id} options={list.map((x) => ({ value: x.id, label: x.name }))} onChange={(provider) => h.settings({ provider })} />}
      {p.ready ? <><Connected p={p} /><div className="rows"><Model s={s} p={p} /></div>{a.busy && <p className="hint">This takes several minutes, once. Claude Code is only the tool here. It uses {p.name}, and needs no Claude account.</p>}</> : <Connect key={p.id} p={p} onDone={() => { if (!s.hermes.installed) void setUp(); }} />}
      <Problem text={a.error} />
    </Frame>
  );
}

/** For later evenings when the plan's limit is reached. Optional, and closed until asked for. */
function Backup({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('openrouter-free');
  const now = s.providers.find((p) => p.id === s.settings.backups[0]);
  const add = (backup: string) => void h.settings({ backups: [...new Set([...s.settings.backups, backup])] });
  if (now?.ready) return <p className="ok"><Icon name="check" /> {now.name} takes over when your Claude limit is reached.</p>;
  if (!open) return <button type="button" className="link" onClick={() => setOpen(true)}>Add a free backup for when your limit is reached</button>;
  const list = s.providers.filter((p) => FREE.includes(p.kind));
  const p = list.find((x) => x.id === id)!;
  return <div className="stack wide">
    <Choices label="Backup" value={id} options={list.map((x) => ({ value: x.id as string, label: short(x.name) }))} onChange={setId} />
    {p.ready ? <Button onClick={() => add(p.id)}>Use {p.name}</Button> : <Connect key={id} p={p} onDone={() => add(id)} />}
  </div>;
}

function MessagesStep({ s, next }: StepProps) {
  const on = messagesOn(s);
  return <Frame title="Get news on your phone" lead="Hermes writes to you when a video is out or needs your word, and you can answer from anywhere." action={<Button kind={on ? 'main' : 'plain'} onClick={next}>{on ? 'Continue' : 'Skip for now'}</Button>}>
    {on ? <><MessagesReady s={s} /><MessageKinds s={s} brief /></> : <MessagesSetup s={s} />}
  </Frame>;
}

function ClaudeStep({ s, next }: StepProps) {
  const a = useAction();
  const [code, setCode] = useState('');
  const done = s.claude.signedIn && s.hermes.installed;
  const stage = !s.claude.installed ? 'Installing Claude Code' : !s.claude.signedIn ? 'Waiting for your browser' : 'Setting up Hermes';
  return (
    <Frame title="Connect Claude" lead="Claude animates and edits. Hermes plans, writes and learns. One sign-in connects both, and it stays between you and Anthropic."
      action={done ? <Button kind="main" onClick={next}>Continue</Button> : <Button kind="main" busy={a.busy} onClick={() => a.run(h.claudeSignIn)}>{a.busy ? stage : s.claude.signedIn ? 'Set up Hermes' : 'Sign in with Claude'}</Button>}>
      {done && <p className="ok"><Icon name="check" /> Connected{s.claude.email ? ` as ${s.claude.email}` : ''}. Hermes is ready.</p>}
      {done && <Backup s={s} />}
      {a.busy && !s.claude.installed && <p className="hint">This takes a minute or two, once.</p>}
      {a.busy && s.claude.signedIn && !s.hermes.installed && <p className="hint">Hermes brings its own tools, so this can take several minutes.</p>}
      {a.busy && s.claude.signInUrl && (
        <div className="stack">
          <p className="hint">If no page opened, <button type="button" className="link" onClick={() => h.openUrl(s.claude.signInUrl!)}>open it here</button>. If the page shows a code, paste it below.</p>
          <form className="inline" onSubmit={(e) => { e.preventDefault(); if (code.trim()) { void h.claudeCode(code); setCode(''); } }}>
            <input aria-label="Code from the page" placeholder="Code" value={code} onChange={(e) => setCode(e.target.value)} /><Button type="submit" disabled={!code.trim()}>Use code</Button>
          </form>
          <button type="button" className="link" onClick={() => h.claudeCancel()}>Cancel</button>
        </div>
      )}
      <Problem text={a.error} />
    </Frame>
  );
}

function Language({ s, next }: StepProps) {
  return <Frame title="Choose the language" lead="For this app, the narration and everything on YouTube." action={<Button kind="main" onClick={next}>Continue</Button>}>
    <Choices label="Language" value={s.settings.language} options={LANGUAGES} onChange={(language) => h.settings({ language })} />
  </Frame>;
}

function ModeStep({ s, next }: StepProps) {
  return <Frame title="Who has the last word?" lead="You can switch at any time." action={<Button kind="main" onClick={next}>Continue</Button>}>
    <Choices label="Mode" value={s.settings.mode} onChange={(m) => h.mode(m)} options={[
      { value: 'manual', label: 'Manual, recommended to start', note: 'Each finished video waits for your approval. Hydrogen suggests automatic once Hermes knows your channel.' },
      { value: 'auto', label: 'Automatic', note: 'Everything runs without you, including publishing.' },
    ]} />
  </Frame>;
}

function YouTubeStep({ s, next }: StepProps) {
  const a = useAction();
  const { hasClient, connected, channel } = s.youtube;
  const missing = connected && !channel;
  useEffect(() => {
    if (!missing) return;
    const t = setInterval(() => { h.youtubeCheck().catch(() => {}); }, 6000);
    return () => clearInterval(t);
  }, [missing]);
  return (
    <Frame title={missing ? 'Create your channel' : 'Connect your YouTube channel'} action={channel && <Button kind="main" onClick={next}>Continue</Button>}>
      {!hasClient && <GoogleKey />}
      {!connected && s.channels.length === 1 && <button type="button" className="link" onClick={() => a.run(h.singleAdd)}>No channel? Make a single video without one</button>}
      {hasClient && !connected && <><p className="hint">Have more than one channel? Google asks which one to use.</p><ConnectYouTube /></>}
      {missing && <div className="stack">
        <p>This account has no channel yet. YouTube only allows creating one on its own site, and it takes a few seconds.</p>
        <Button kind="main" onClick={() => h.link('create-channel')}>Create a channel on YouTube</Button>
        <p className="hint">Hydrogen notices when it is there.</p>
        <button type="button" className="link" onClick={() => a.run(h.youtubeDisconnect)}>Use another account</button>
      </div>}
      {channel && <>
        <div className="channel">{channel.avatar ? <img src={channel.avatar} alt="" /> : <Mark size={56} />}<div><b>{channel.title}</b><span>{channel.subscribers.toLocaleString('en-US')} subscribers, {channel.videoCount} videos</span></div></div>
        <button type="button" className="link" onClick={() => a.run(h.youtubeDisconnect)}>Use another account</button>
      </>}
      <Problem text={a.error} />
    </Frame>
  );
}

function Identity({ s, next }: StepProps) {
  const c = s.youtube.channel;
  const a = useAction();
  const apply = useAction();
  const [name, setName] = useState(c?.title ?? '');
  const [description, setDescription] = useState(c?.description ?? '');
  const [keywords, setKeywords] = useState<string[]>([]);
  const [pics, setPics] = useState<{ avatar: string | null; banner: string | null }>({ avatar: null, banner: null });
  const [asking, setAsking] = useState(false);
  const [topic, setTopic] = useState(s.settings.about);
  const [finish, setFinish] = useState(false);

  const put = async (kind: 'avatar' | 'banner', data: string) => { await h.identityPicture(kind, data); setPics((p) => ({ ...p, [kind]: data })); };
  const pick = (kind: 'avatar' | 'banner') => (f?: File | null) => { if (f) void a.run(async () => put(kind, await fit(kind, await readFile(f)))); };
  const generate = () => a.run(async () => {
    await h.settings({ about: topic.trim() });
    const d = await h.identityDraft(topic);
    setName(d.name); setDescription(d.description); setKeywords(d.keywords); setAsking(false);
    await put('avatar', await fromSvg('avatar', d.avatarSvg));
    await put('banner', await fromSvg('banner', d.bannerSvg));
  });
  const save = async () => {
    let more = false;
    if (await apply.run(async () => { more = (await h.identityApply({ name, description, keywords, banner: Boolean(pics.banner), avatar: Boolean(pics.avatar) })).finishOnYouTube; })) { if (more) setFinish(true); else next(); }
  };

  if (finish) return (
    <Frame title="One thing only YouTube can do" lead="The description and banner are saved. YouTube does not let apps change a channel's name or profile picture."
      action={<Button kind="main" onClick={next}>Continue</Button>}>
      <ol className="plain-steps">
        <li>Open your channel's page. The new name is copied for you, and the folder with the picture opens too.</li>
        <li>Paste the name, choose the picture, and press Publish.</li>
      </ol>
      <Button onClick={() => h.finishOnYouTube(name)}>Open YouTube</Button>
    </Frame>
  );
  return (
    <Frame title="Review your channel" action={<Button kind="main" busy={apply.busy} disabled={!name.trim() || a.busy} onClick={save}>{apply.busy ? 'Saving' : 'Continue'}</Button>}>
      <div className="identity">
        <label className="banner-pick" aria-label="Choose a banner">{pics.banner ? <img src={pics.banner} alt="Banner" /> : <span>Choose a banner</span>}<input type="file" accept="image/*" onChange={(e) => pick('banner')(e.target.files?.[0])} /></label>
        <label className="avatar-pick" aria-label="Choose a profile picture">{pics.avatar || c?.avatar ? <img src={pics.avatar ?? c!.avatar} alt="Profile picture" /> : <span>Picture</span>}<input type="file" accept="image/*" onChange={(e) => pick('avatar')(e.target.files?.[0])} /></label>
      </div>
      <label className="field"><span>Name</span><input value={name} maxLength={50} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>Description</span><textarea rows={3} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} /></label>
      {asking ? (
        <form className="inline" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
          <input autoFocus aria-label="What is the channel about?" placeholder="In a few words, what is it about?" value={topic} onChange={(e) => setTopic(e.target.value)} />
          <Button type="submit" busy={a.busy} disabled={!topic.trim()}>{a.busy ? 'Designing' : 'Create'}</Button>
        </form>
      ) : <Button onClick={() => setAsking(true)}>Let Claude create it all</Button>}
      <Problem text={a.error || apply.error} />
    </Frame>
  );
}

function About({ s, next }: StepProps) {
  const [text, setText] = useState(s.settings.about);
  const a = useAction();
  return (
    <Frame title="What is the channel about?" lead="Say it in your own words: topics, mood, audience, what to avoid. Hermes keeps this for good."
      action={<Button kind="main" busy={a.busy} disabled={text.trim().length < 10} onClick={async () => { if (await a.run(() => h.settings({ about: text.trim() }))) next(); }}>Continue</Button>}>
      <textarea className="about" autoFocus rows={7} aria-label="What the channel is about" placeholder="Short animated stories about strange deep-sea animals. Calm, a little funny, and always true." value={text} onChange={(e) => setText(e.target.value)} />
    </Frame>
  );
}

function RhythmStep({ s, next }: StepProps) {
  return <Frame title="How should it post?" lead="Leave anything on automatic and Hermes decides, then adjusts as it learns." action={<Button kind="main" onClick={next}>Continue</Button>}><Rhythm s={s.settings} /></Frame>;
}

function FootageStep({ s, next }: StepProps) {
  return <Frame title="May it use real footage?" lead="Hydrogen can download videos from the internet with yt-dlp, and Claude puts pieces of them into yours. You can change all of this later in the settings." action={<Button kind="main" onClick={next}>Continue</Button>}><Footage s={s.settings} /></Frame>;
}

/** The programs, and how far the ones being installed are. */
export function ToolList({ tools }: { tools: ToolStatus[] }) {
  return <ul className="tools">
    {tools.map((t) => (
      <li key={t.id} data-state={t.state}><span>{t.name}</span>
        <span className="tool-state">{t.state === 'ready' ? <><Icon name="check" /> Ready</> : t.state === 'installing' ? `${t.detail}${t.progress ? ` ${Math.round(t.progress * 100)}%` : ''}` : t.state === 'error' ? t.detail : 'Not installed'}</span>
        {t.state === 'installing' && <i className="bar" style={{ transform: `scaleX(${t.progress ?? 0.02})` }} />}
      </li>
    ))}
  </ul>;
}

function Ready({ s }: StepProps) {
  const a = useAction();
  const [failed, setFailed] = useState<string[]>([]);
  const tools = s.tools.filter((t) => t.id !== 'ytdlp' || s.settings.footage);
  const missing = tools.filter((t) => t.state !== 'ready');
  const essential = s.tools.filter((t) => t.id === 'blender' || t.id === 'filmcraft').every((t) => t.state === 'ready');
  const begin = () => a.run(async () => {
    if (missing.length) { const r = await h.installStudio(); setFailed(r.failed); if (r.failed.length) return; }
    await h.finish();
  });
  return (
    <Frame title={missing.length ? 'Last step: the studio' : 'Everything is ready'} lead={missing.length ? 'Claude makes your videos with Blender and the ArtCraft apps. Hydrogen downloads what is missing, about 1 GB, from their official sites.' : 'Claude and Hermes start on your first video now. It can take a few hours, and you can close the window.'}
      action={<div className="stack"><Button kind="main" busy={a.busy} onClick={begin}>{a.busy ? 'Getting ready' : missing.length ? 'Install and start' : 'Start Hydrogen'}</Button>
        {failed.length > 0 && essential && !a.busy && <button type="button" className="link" onClick={() => a.run(h.finish)}>Start without the rest</button>}</div>}>
      <ToolList tools={tools} />
      <div className="rows"><Row title="Start with Windows" note="Hydrogen has to be running to make videos."><Switch label="Start with Windows" on={s.settings.launchAtLogin} onChange={(launchAtLogin) => h.settings({ launchAtLogin })} /></Row>
        {!s.power.problem && <Row title="Sleep when everything is done" note="The computer wakes by itself for the next piece of work."><Switch label="Sleep when everything is done" on={s.settings.powerControl} onChange={(powerControl) => h.settings({ powerControl })} /></Row>}</div>
      <Problem text={a.error} />
    </Frame>
  );
}

const STEPS = [Look, AiStep, ConnectStep, Language, ModeStep, YouTubeStep, Identity, About, RhythmStep, FootageStep, MessagesStep, Ready];
/** A further channel only needs what belongs to the channel. */
const EXTRA_STEPS = [YouTubeStep, Identity, About, RhythmStep, FootageStep, ModeStep, Ready];
