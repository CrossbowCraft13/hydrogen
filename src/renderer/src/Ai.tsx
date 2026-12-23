import { useState, type ReactNode } from 'react';
import type { Effort, ProviderId, ProviderView, Snapshot } from '../../shared/types';
import { h, useAction } from './bridge';
import { when } from './format';
import { Button, Choices, Icon, Problem, Row, Select, Switch } from './ui';

const GROUPS: [ProviderView['kind'][], string][] = [[['subscription'], 'Recommended'], [['free', 'local'], 'Free'], [['key', 'custom'], 'With your own key']];
export const groupsOf = (list: ProviderView[]) => GROUPS.map(([kinds, label]) => ({ label, options: list.filter((p) => kinds.includes(p.kind)).map((p) => ({ value: p.id as string, label: p.ready ? p.name : `${p.name}, not connected` })) })).filter((g) => g.options.length);

/** Connects one AI: a key or an address, one check, done. */
export function Connect({ p, onDone, action = 'Check and connect' }: { p: ProviderView; onDone: () => void; action?: string }) {
  const a = useAction();
  const page = useAction();
  const [key, setKey] = useState('');
  const [url, setUrl] = useState(p.kind === 'local' || !p.url ? '' : p.url);
  const go = async () => { if (await a.run(() => h.providerConnect(p.id, key, url))) { setKey(''); onDone(); } };
  return (
    <form className="connect" key={p.id} onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <p className="hint">{p.note}</p>
      {p.warning && <p className="caution"><Icon name="alert" /><span>{p.warning}</span></p>}
      {p.kind === 'custom' && <label className="field"><span>Address</span><input value={url} placeholder="https://example.com/v1" onChange={(e) => setUrl(e.target.value)} /></label>}
      {p.kind !== 'local' && <label className="field"><span>{p.needsKey ? 'Key' : 'Key, if it needs one'}</span><input type="password" autoComplete="off" value={key} placeholder={p.hasKey ? 'A key is saved' : 'Paste your key'} onChange={(e) => setKey(e.target.value)} /></label>}
      <div className="connect-actions">
        <Button type="submit" kind="main" busy={a.busy} disabled={(p.needsKey && !p.hasKey && !key.trim()) || (p.kind === 'custom' && !url.trim())}>{a.busy ? 'Trying it out' : action}</Button>
        {p.canGetKey && <Button busy={page.busy} onClick={() => page.run(() => h.providerKeyPage(p.id))}>{page.busy ? 'Getting it ready' : 'Get a key'}</Button>}
      </div>
      {page.busy && p.id === 'deepai' && <p className="hint">The first time takes about a minute. Then your browser opens.</p>}
      <Problem text={a.error || page.error} />
    </form>
  );
}

/** Which model of a connected AI is used, and whether it can see. */
export function Model({ s, p }: { s: Snapshot; p: ProviderView }) {
  const a = useAction();
  const chosen = s.settings.models[p.id] ?? '';
  const list = [...new Set([...(chosen ? [chosen] : []), ...p.models])];
  return <>
    <Row title="Model" note={a.busy ? 'Trying it out' : p.sees === false ? 'This model cannot see pictures, so Claude works without looking at its own frames. Videos will be weaker.' : undefined}>
      <Select label={`Model of ${p.name}`} value={chosen} disabled={a.busy} options={[{ value: '', label: p.model && !chosen ? `Automatic (${p.model})` : 'Automatic' }, ...list.map((m) => ({ value: m, label: m }))]} onChange={(m) => a.run(() => h.providerCheck(p.id, m || null))} />
    </Row>
    <Problem text={a.error} />
  </>;
}

type Slot = 'provider' | 'hermesProvider' | 'fallback';

/** The AI part of the settings. Choosing one that is not connected yet asks for its key first, and only then changes anything. */
export function AiSettings({ s, claude }: { s: Snapshot; claude: ReactNode }) {
  const [pending, setPending] = useState<{ slot: Slot; id: ProviderId } | null>(null);
  const [again, setAgain] = useState(false);
  const { settings: set, providers } = s;
  const find = (id: ProviderId | null) => providers.find((p) => p.id === id);
  const pick = (slot: Slot, id: string) => {
    setAgain(false);
    const p = find(id);
    if (p && !p.ready && id !== 'claude') { setPending({ slot, id }); return; }
    setPending(null);
    void h.settings({ [slot]: id || null });
  };
  const waiting = (slot: Slot) => {
    const p = pending?.slot === slot ? find(pending.id) : null;
    return p && <Connect p={p} onDone={() => { void h.settings({ [slot]: p.id }); setPending(null); }} />;
  };
  const off = (p: ProviderView) => p.hasKey && <button type="button" className="link small" aria-label={p.id === 'deepai' ? undefined : `Disconnect ${p.name}`} onClick={() => h.providerForget(p.id)}>{p.id === 'deepai' ? 'Disconnect and delete its sign-in' : 'Disconnect'}</button>;
  const value = (slot: Slot, now: string) => (pending?.slot === slot ? pending.id : now);
  const main = find(set.provider)!;
  const backup = find(set.fallback);
  const limited = main.limitedUntil ? `At its limit until ${when(main.limitedUntil)}.${s.using.claude && s.using.claude !== main.id ? ` ${find(s.using.claude)?.name} works until then.` : ''}` : undefined;
  return (
    <div className="rows">
      <Row title="Claude Code uses" note={limited ?? (main.id === 'claude' ? undefined : 'Claude Code does the work, with this AI behind it.')}>
        <Select label="Claude Code uses" value={value('provider', set.provider)} groups={groupsOf(providers)} onChange={(id) => pick('provider', id)} />
      </Row>
      {waiting('provider')}
      {[main, find(set.hermesProvider === 'same' ? null : set.hermesProvider), backup].some((p) => p?.id === 'claude') && claude}
      {main.id === 'claude'
        ? <Row title="Model" note="Opus makes better videos. Sonnet uses less of your Claude plan."><Choices label="Animator" value={set.model} options={[{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }]} onChange={(model) => h.settings({ model })} /></Row>
        : main.ready && <><Model s={s} p={main} />{again ? <Connect p={main} action="Save" onDone={() => setAgain(false)} /> : <div className="links"><button type="button" className="link small" onClick={() => setAgain(true)}>{main.kind === 'local' ? 'Check it again' : 'Change the key'}</button>{off(main)}</div>}</>}
      <Row title="Effort" note="How long it thinks. More takes longer and uses more."><Select label="Effort" value={set.effort} options={EFFORTS} onChange={(effort) => h.settings({ effort: effort as Effort })} /></Row>
      <Row title="Hermes uses">
        <Select label="Hermes uses" value={value('hermesProvider', set.hermesProvider)} options={[{ value: 'same', label: 'The same' }]} groups={groupsOf(providers)} onChange={(id) => pick('hermesProvider', id)} />
      </Row>
      {waiting('hermesProvider')}
      <Row title="Backup" note="Takes over while the first one is at its limit, and steps back when the limit ends.">
        <Select label="Backup" value={value('fallback', set.fallback ?? '')} options={[{ value: '', label: 'None' }]} groups={groupsOf(providers.filter((p) => p.id !== set.provider))} onChange={(id) => pick('fallback', id)} />
      </Row>
      {waiting('fallback')}
      {backup && backup.id !== 'claude' && backup.id !== set.provider && backup.ready && <><Model s={s} p={backup} /><div className="links">{off(backup)}</div></>}
      <Row title="Claude team" note="One Claude leads, and specialists each make one part of the video at the same time. Faster, but reaches your limit sooner. When off, a single Claude makes everything.">
        <Switch label="Claude team" on={set.agents !== 1} onChange={(on) => h.settings({ agents: on ? null : 1 })} />
      </Row>
      {set.agents !== 1 && <Row title="Specialists at once" note="Automatic picks what suits this computer and your AI. For a small computer or an AI on it, that is a single one.">
        <Select label="Specialists at once" value={String(set.agents ?? '')} options={[{ value: '', label: 'Automatic' }, ...[2, 3, 4, 5, 6, 8].map((n) => ({ value: String(n), label: String(n) }))]} onChange={(n) => h.settings({ agents: n ? Number(n) : null })} />
      </Row>}
    </div>
  );
}

const EFFORTS: { value: Effort; label: string }[] = [{ value: 'auto', label: 'Automatic' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Very high' }, { value: 'max', label: 'Maximum' }];

/** Says that an AI is ready, for the wizard. */
export function Connected({ p }: { p: ProviderView }) {
  return <p className="ok"><Icon name="check" /> {p.name} works{p.sees === false ? ', but this model cannot see pictures' : ''}.</p>;
}
