import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { NoticeAction, Snapshot, UpdateStatus } from '../../shared/types';
import { AiSettings } from './Ai';
import { h, useAction } from './bridge';
import { CommentsTab } from './Comments';
import { ago } from './format';
import { ConnectYouTube, GoogleKey } from './GoogleKey';
import { MessageKinds, MessagesSetup } from './Messages';
import { LANGUAGES } from './options';
import { Footage } from './Footage';
import { Rhythm } from './Rhythm';
import { ThemePicker, ThemeRows } from './Themes';
import { Button, Choices, Icon, Problem, Row, Switch, type IconName } from './ui';

type TabProps = { s: Snapshot; onClose: () => void };
interface Tab {
  id: string;
  label: string;
  icon: IconName;
  /** The heading, when the label alone does not say enough. */
  title?: (s: Snapshot) => string;
  /** Left out where it has nothing to say, like the channel's settings while a single video is on screen. */
  shown?: (s: Snapshot) => boolean;
  body: (p: TabProps) => ReactNode;
}

/** The tabs, in their order at the side. A new group of settings is one more line here. */
const TABS = [
  { id: 'channel', label: 'Channel', icon: 'film', shown: (s) => !s.single, title: (s) => (s.channels.length > 1 ? `Channel: ${s.youtube.channel?.title ?? 'not connected'}` : 'Channel'), body: ChannelTab },
  { id: 'comments', label: 'Comments', icon: 'chat', shown: (s) => !s.single, body: CommentsTab },
  { id: 'ai', label: 'AI', icon: 'spark', body: AiTab },
  { id: 'messages', label: 'Messages', icon: 'phone', body: MessagesTab },
  { id: 'power', label: 'Power', icon: 'power', body: PowerTab },
  { id: 'theme', label: 'Theme', icon: 'style', body: ThemeTab },
  { id: 'app', label: 'App', icon: 'screen', body: AppTab },
] as const satisfies readonly Tab[];
export type SettingsTab = (typeof TABS)[number]['id'];

/** Where a notice that needs the settings leads. */
export const tabFor = (type: NoticeAction['type']): SettingsTab | null => (type === 'connect-youtube' ? 'channel' : type === 'connect-claude' || type === 'connect-ai' ? 'ai' : null);

/** All settings, on a page that takes the whole window. Escape goes back. */
export function SettingsPage({ s, at, onTab, onClose }: { s: Snapshot; at: SettingsTab; onTab: (t: SettingsTab) => void; onClose: () => void }) {
  const tabs = (TABS as readonly Tab[]).filter((t) => t.shown?.(s) ?? true);
  const tab = tabs.find((t) => t.id === at) ?? tabs[0];
  const side = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const chosen = () => side.current?.querySelector<HTMLElement>('[aria-selected=true]');
  useEffect(() => { chosen()?.focus(); }, []);
  useLayoutEffect(() => { pane.current?.scrollTo(0, 0); }, [tab.id]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      (document.activeElement as HTMLElement | null)?.blur(); // What is being typed is saved when its field is left.
      onClose();
    };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  });
  const move = (e: React.KeyboardEvent) => {
    const i = tabs.indexOf(tab), n = tabs.length;
    const to = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    onTab(tabs[to].id as SettingsTab);
    side.current?.querySelectorAll<HTMLElement>('[role=tab]')[to].focus();
  };
  const Body = tab.body;
  return (
    <main className="settings" aria-label="Settings">
      <nav className="settings-side panel">
        <div className="settings-head"><button type="button" className="icon-button" aria-label="Back to the dashboard" onClick={onClose}><Icon name="back" /></button><h1>Settings</h1></div>
        <div className="settings-tabs" role="tablist" aria-label="Settings" aria-orientation="vertical" ref={side} onKeyDown={move}>
          {tabs.map((t) => <button key={t.id} id={`settings-${t.id}`} type="button" role="tab" aria-selected={t === tab} aria-controls="settings-pane" tabIndex={t === tab ? 0 : -1} onClick={() => onTab(t.id as SettingsTab)}><Icon name={t.icon} /><span>{t.label}</span></button>)}
        </div>
      </nav>
      <section className="settings-pane panel" id="settings-pane" role="tabpanel" aria-labelledby={`settings-${tab.id}`}>
        <div className="settings-scroll" ref={pane}><div className="settings-body" key={`${tab.id}-${s.channelId}`}><h2>{tab.title?.(s) ?? tab.label}</h2><Body s={s} onClose={onClose} /></div></div>
      </section>
    </main>
  );
}

function ChannelTab({ s, onClose }: TabProps) {
  const yt = useAction();
  const remove = useAction();
  const [sure, setSure] = useState(false);
  const lost = s.youtube.needsReconnect || !s.youtube.connected;
  return <>
    <div className="rows">
      <Row title="YouTube" note={lost ? 'Not connected' : s.youtube.channel?.title}>
        {!lost && <Button kind="quiet" busy={yt.busy} onClick={() => yt.run(h.youtubeDisconnect)}>Disconnect</Button>}
      </Row>
      {lost && (s.youtube.hasClient ? <ConnectYouTube /> : <GoogleKey />)}
      <Problem text={yt.error} />
    </div>
    <h3>Content</h3>
    <About value={s.settings.about} />
    <Rhythm s={s.settings} />
    <div className="rows more"><Language s={s} /></div>
    <h3>Real footage</h3>
    <Footage s={s.settings} />
    {s.channels.filter((c) => !c.single).length > 1 && <><h3>Remove</h3><div className="rows"><Row title="Remove this channel" note={sure ? 'It stops here and is signed out. Nothing on YouTube changes. Connect it again later and Hermes still remembers it.' : undefined}>
      {sure ? <Button kind="danger" busy={remove.busy} onClick={async () => { if (await remove.run(() => h.channelRemove(s.channelId))) onClose(); }}>Remove</Button> : <Button kind="quiet" onClick={() => setSure(true)}>Remove</Button>}
    </Row><Problem text={remove.error} /></div></>}
  </>;
}

/** Saved shortly after typing stops, and at once when the field is left. Until it is touched, it shows what is saved, also when that changes from the phone. */
function About({ value }: { value: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const save = () => {
    const about = draft?.trim() ?? '';
    if (about.length < 10 || about === value) return false;
    void h.settings({ about });
    return true;
  };
  useEffect(() => { const t = setTimeout(save, 600); return () => clearTimeout(t); }, [draft]);
  useEffect(() => { if (document.activeElement !== box.current) setDraft(null); }, [value]);
  return <label className="field"><span>What it is about</span><textarea ref={box} rows={4} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (!save()) setDraft(null); }} /></label>;
}

function Language({ s }: { s: Snapshot }) {
  return <Row title="Language"><Choices label="Language" value={s.settings.language} options={LANGUAGES} onChange={(language) => h.settings({ language })} /></Row>;
}

function AiTab({ s }: TabProps) {
  const claude = useAction();
  return <AiSettings s={s} claude={<>
    <Row title="Claude plan" note={s.claude.signedIn ? `Signed in${s.claude.email ? ` as ${s.claude.email}` : ''}` : 'Signed out'}>
      {s.claude.signedIn ? <Button kind="quiet" onClick={() => h.link('claude-usage')}>See usage</Button> : <Button kind="main" busy={claude.busy} onClick={() => claude.run(h.claudeSignIn)}>Sign in with Claude</Button>}
    </Row>
    <Problem text={claude.error} />
  </>} />;
}

function MessagesTab({ s }: TabProps) {
  return <><MessagesSetup s={s} /><h3>What is worth a message</h3><MessageKinds s={s} /></>;
}

function PowerTab({ s }: TabProps) {
  const wake = useAction();
  return (
    <div className="rows">
      <Row title="Sleep when everything is done" note={s.power.problem ?? 'The computer wakes for the next piece of work. It never sleeps while you use it, and starts a countdown 5 minutes after the last touch of mouse or keyboard. The power button at the top of the dashboard does the same.'}>
        <Switch label="Sleep when everything is done" on={s.settings.powerControl} onChange={(powerControl) => h.settings({ powerControl })} />
      </Row>
      {s.power.wakeBlocked && <Row title="Windows may not wake up by itself" note="Hydrogen will not put the computer to sleep until this is allowed."><Button busy={wake.busy} onClick={() => wake.run(h.powerAllowWake)}>Allow</Button></Row>}
      <Problem text={wake.error} />
      <Row title="Sleep even when another program is busy" note={s.settings.sleepAnyway ? 'Only you and Hydrogen\'s own work keep the computer awake. Films, calls and downloads do not.' : 'Films keep the computer awake. For music, a game, a download or another open program, it waits 30 minutes instead of 5.'}>
        <Switch label="Sleep even when another program is busy" on={s.settings.sleepAnyway} onChange={(sleepAnyway) => h.settings({ sleepAnyway })} />
      </Row>
      {s.settings.backups.length > 0 && <Row title="Stay awake for the backup" note={s.settings.backupKeepsAwake ? 'At the limit, the backup works on, with simpler videos.' : 'At the limit, the computer sleeps until the first AI can go on.'}>
        <Switch label="Stay awake for the backup" on={s.settings.backupKeepsAwake} onChange={(backupKeepsAwake) => h.settings({ backupKeepsAwake })} />
      </Row>}
      <Row title="Power priority" note={!s.gear.works ? 'Power priority works on Windows.' : s.settings.powerPriority ? 'Hydrogen takes little while it is minimized, closed or behind a fullscreen app, and as much as it needs while you are away.' : 'Off. Hydrogen takes the same whether you are there or not.'}>
        <Switch label="Power priority" on={s.settings.powerPriority} onChange={(powerPriority) => h.settings({ powerPriority })} />
      </Row>
    </div>
  );
}

function ThemeTab({ s }: TabProps) {
  return <><ThemePicker s={s.settings} /><div className="rows"><ThemeRows s={s.settings} /></div></>;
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

function AppTab({ s }: TabProps) {
  const update = useAction();
  const missing = s.tools.filter((t) => t.state !== 'ready' && (t.id !== 'ytdlp' || s.single || s.settings.footage));
  return <>
    <div className="rows">
      <Row title="Start with Windows"><Switch label="Start with Windows" on={s.settings.launchAtLogin} onChange={(launchAtLogin) => h.settings({ launchAtLogin })} /></Row>
      <Row title="Hardware acceleration" note={!s.settings.hardwareAcceleration ? 'Off. Everything runs on the processor. The app window changes after a restart.' : s.hardware ? `Rendering: ${s.hardware.renderer}. Encoding: ${s.hardware.encoderName}.` : 'Checking your graphics card'}>
        <Switch label="Hardware acceleration" on={s.settings.hardwareAcceleration} onChange={(hardwareAcceleration) => h.settings({ hardwareAcceleration })} />
      </Row>
      {missing.length > 0 && <Row title="Missing apps" note={missing.map((t) => t.name).join(', ')}><Button busy={s.tools.some((t) => t.state === 'installing')} onClick={() => h.installStudio()}>Install</Button></Row>}
      {s.single && <Language s={s} />}
    </div>
    <h3>Updates</h3>
    <div className="rows">
      <Row title={`Hydrogen ${s.update.version}`} note={updateLine(s.update)}>
        {s.update.phase === 'ready' ? <Button kind="main" onClick={() => h.updateInstall()}>Restart and update</Button>
          : s.update.phase !== 'off' && <Button kind="quiet" busy={update.busy || s.update.phase === 'checking' || s.update.phase === 'downloading'} onClick={() => update.run(h.updateCheck)}>Check now</Button>}
      </Row>
      <Row title="Update automatically"><Switch label="Update automatically" on={s.settings.autoUpdate} onChange={(autoUpdate) => h.settings({ autoUpdate })} /></Row>
      <Problem text={update.error} />
    </div>
  </>;
}
