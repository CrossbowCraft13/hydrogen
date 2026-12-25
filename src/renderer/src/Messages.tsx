import { useState } from 'react';
import { amountOf, amountSettings, hourName, NEWS, type Amount } from '../../shared/news';
import type { ChatPlatform, Snapshot } from '../../shared/types';
import { h, useAction } from './bridge';
import { Button, Choices, Icon, Problem, Row, Select, Switch } from './ui';

const NAMES: Record<ChatPlatform, string> = { telegram: 'Telegram', discord: 'Discord', slack: 'Slack' };
const HOW: Record<ChatPlatform, string[]> = {
  telegram: ['Open BotFather in Telegram and send it /newbot.', 'Give your bot any name. BotFather answers with a token.', 'Paste the token here.'],
  discord: ['Create an application, open Bot, and switch on Message Content Intent.', 'Under OAuth2, invite the bot to a server that you are in.', 'Copy the bot\'s token and paste it here.'],
  slack: ['Open Slack below. The app is filled in already, so press Create, then Install.', 'The bot token is under OAuth & Permissions.', 'Under Basic Information, make an app-level token with connections:write.'],
};

/** Connects the owner's phone: a bot of their own, and a code that proves who they are. */
export function MessagesSetup({ s }: { s: Snapshot }) {
  const m = s.messaging;
  const a = useAction();
  const [on, setOn] = useState<ChatPlatform>(m.platform ?? 'telegram');
  const [token, setToken] = useState('');
  const [extra, setExtra] = useState('');
  const name = NAMES[m.platform ?? on];
  if (m.phase === 'on' || (m.to !== null && m.phase === 'starting')) return (
    <div className="rows">
      <Row title={name} note={m.phase === 'on' ? `Writes to ${m.to || 'you'}. Write back as you would to a person: ask what is going on, or say what should change.` : 'Connecting'}>
        <div className="connect-actions"><Button kind="quiet" busy={a.busy} onClick={() => a.run(h.messagingTest)}>Send a test</Button><Button kind="quiet" onClick={() => a.run(h.messagingDisconnect)}>Disconnect</Button></div>
      </Row>
      <Problem text={a.error} />
    </div>
  );
  if (m.phase === 'pairing') return (
    <div className="pairing">
      <p>{m.link ? 'Open your bot and press Start, or send it this code.' : `Send this code to your bot in ${name}, so it knows you.`}</p>
      <strong aria-label={m.code!.split('').join(' ')}>{m.code}</strong>
      {m.link && <Button kind="main" onClick={() => h.openUrl(m.link!)}>Open your bot</Button>}
      <p className="hint" role="status"><span className="spinner" /> Waiting for your message</p>
      <button type="button" className="link" onClick={() => a.run(h.messagingDisconnect)}>Cancel</button>
    </div>
  );
  const starting = m.phase === 'starting' || a.busy;
  return (
    <form className="connect" onSubmit={(e) => { e.preventDefault(); void a.run(() => h.messagingConnect(on, token, extra)); }}>
      <Choices label="Where" value={on} options={(Object.keys(NAMES) as ChatPlatform[]).map((value) => ({ value, label: NAMES[value] }))} onChange={setOn} />
      <ol className="plain-steps">{HOW[on].map((x) => <li key={x}>{x}</li>)}</ol>
      <label className="field"><span>Bot token</span><input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /></label>
      {on === 'slack' && <label className="field"><span>App token</span><input type="password" autoComplete="off" value={extra} placeholder="xapp-" onChange={(e) => setExtra(e.target.value)} /></label>}
      <div className="connect-actions"><Button type="submit" kind="main" busy={starting} disabled={!token.trim()}>{starting ? 'Connecting' : 'Connect'}</Button><Button kind="quiet" onClick={() => h.messagingHelp(on)}>Open {on === 'telegram' ? 'BotFather' : NAMES[on]}</Button></div>
      {starting && <p className="hint">The first time can take a few minutes.</p>}
      <Problem text={a.error || (m.phase === 'error' ? m.message : '')} />
    </form>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourName(h) }));
const AMOUNTS: { value: Amount; label: string }[] = [{ value: 'little', label: 'Only what needs me' }, { value: 'normal', label: 'Normal' }, { value: 'everything', label: 'Everything' }];

/** What Hermes writes about on its own. `brief` leaves out the single switches. */
export function MessageKinds({ s, brief }: { s: Snapshot; brief?: boolean }) {
  const set = s.settings;
  const amount = amountOf(set);
  const how = <Row title="How much Hermes writes" note={brief ? 'You can choose each message in the settings.' : amount ? 'Or choose each message below.' : 'Your own choice.'}>
    <Choices label="How much Hermes writes" value={amount} options={AMOUNTS as { value: Amount | null; label: string }[]} onChange={(a) => a && h.settings(amountSettings(a))} />
  </Row>;
  if (brief) return <div className="rows">{how}</div>;
  return <>
    <div className="rows">{how}</div>
    {s.messaging.to === null && s.messaging.phase !== 'on' && <p className="hint">Hermes writes once your phone is connected.</p>}
    {[...new Set(NEWS.map((n) => n.group))].map((g) => <section key={g} className="news-group" aria-label={g}>
      <h4>{g}</h4>
      <div className="rows">
        {NEWS.filter((n) => n.group === g).map((n) => <Row key={n.key} title={n.title} note={n.note}><Switch label={n.title} on={set[n.key]} onChange={(v) => h.settings({ [n.key]: v })} /></Row>)}
      </div>
    </section>)}
    <section className="news-group" aria-label="Summary">
      <h4>Summary</h4>
      <div className="rows"><Row title="Daily summary" note="What went out, what comes next and the last 7 days. If the computer is asleep then, it comes when it wakes.">
        <Select label="Daily summary" value={set.tellDaily === null ? '' : String(set.tellDaily)} options={[{ value: '', label: 'Off' }, ...HOURS]} onChange={(v) => h.settings({ tellDaily: v === '' ? null : Number(v) })} />
      </Row></div>
    </section>
  </>;
}

export const messagesOn = (s: Snapshot) => s.messaging.phase === 'on';
export function MessagesReady({ s }: { s: Snapshot }) { return <p className="ok"><Icon name="check" /> {NAMES[s.messaging.platform!]} is connected.</p>; }
