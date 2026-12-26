import { useState, type ReactNode } from 'react';
import type { Effort, ProviderId, ProviderView, Snapshot, Task } from '../../shared/types';
import { TASKS } from '../../shared/tasks';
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

/** Which model does which task. Closed until asked for, with what is chosen in one line. */
export function TaskModels({ p }: { p: ProviderView }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [trying, setTrying] = useState<Task | null>(null);
  const plan = p.id === 'claude';
  if (p.models.length < 2 || !p.tasks.length) return null;
  const nice = (m: string) => (plan ? m[0].toUpperCase() + m.slice(1) : m);
  const pick = async (task: Task, model: string) => { setTrying(task); await a.run(() => h.providerTask(p.id, task, model || null)); setTrying(null); };
  const used = [...new Set(p.tasks.map((t) => t.model))];
  return <>
    <Row title="Models for single tasks" note={used.length > 1 ? plan ? p.tasks.map((t) => `${TASKS.find((x) => x.task === t.task)!.title}: ${nice(t.model)}.`).join(' ') : `${p.name} works with ${used.length} models: ${used.map(nice).join(', ')}.` : plan ? `${nice(used[0])} directs and builds the scenes. With Sonnet for the scenes, your plan lasts longer.` : `${nice(used[0])} does everything. Some models are better at one thing than at another.`}>
      <Button onClick={() => setOpen(!open)}>{open ? 'Close' : 'Choose'}</Button>
    </Row>
    {open && <div className="tasks">
      {TASKS.flatMap(({ task, title, note }) => {
        const t = p.tasks.find((x) => x.task === task);
        return t ? [<Row key={task} title={title} note={a.busy && trying === task ? 'Trying it out' : note}>
          <Select label={`${title} with ${p.name}`} value={t.chosen ?? ''} disabled={a.busy} options={[{ value: '', label: t.chosen ? 'Automatic' : `Automatic (${nice(t.model)})` }, ...[...new Set([...(t.chosen ? [t.chosen] : []), ...p.models])].map((m) => ({ value: m, label: nice(m) }))]} onChange={(m) => pick(task, m)} />
        </Row>] : [];
      })}
    </div>}
    <Problem text={a.error} />
  </>;
}

type Slot = 'provider' | 'hermesProvider' | 'backup';

/** The AI part of the settings. Choosing one that is not connected yet asks for its key first, and only then changes anything. */
export function AiSettings({ s, claude }: { s: Snapshot; claude: ReactNode }) {
  const [pending, setPending] = useState<{ slot: Slot; id: ProviderId } | null>(null);
  const [again, setAgain] = useState(false);
  const { settings: set, providers } = s;
  const find = (id: ProviderId | null) => providers.find((p) => p.id === id);
  const backups = set.backups.flatMap((id) => { const p = find(id); return p && id !== set.provider ? [p] : []; });
  const order = (ids: ProviderId[]) => void h.settings({ backups: ids });
  const use = (slot: Slot, id: string) => { if (slot !== 'backup') void h.settings({ [slot]: id }); else if (id) order([...backups.map((b) => b.id), id]); };
  const pick = (slot: Slot, id: string) => {
    setAgain(false);
    const p = find(id);
    if (p && !p.ready && id !== 'claude') { setPending({ slot, id }); return; }
    setPending(null);
    use(slot, id);
  };
  const waiting = (slot: Slot) => {
    const p = pending?.slot === slot ? find(pending.id) : null;
    return p && <Connect p={p} onDone={() => { use(slot, p.id); setPending(null); }} />;
  };
  const off = (p: ProviderView) => p.hasKey && <button type="button" className="link small" aria-label={p.id === 'deepai' ? undefined : `Disconnect ${p.name}`} onClick={() => h.providerForget(p.id)}>{p.id === 'deepai' ? 'Disconnect and delete its sign-in' : 'Disconnect'}</button>;
  const value = (slot: Slot, now: string) => (pending?.slot === slot ? pending.id : now);
  const main = find(set.provider)!;
  const rests = (p: ProviderView) => (p.limitedUntil ? p.down ? `Not working right now. Hydrogen tries it again ${when(p.limitedUntil)}.` : `At its limit until ${when(p.limitedUntil)}.` : undefined);
  const limited = main.limitedUntil ? `${rests(main)}${s.using.claude && s.using.claude !== main.id ? ` ${find(s.using.claude)?.name} works until then.` : ''}` : undefined;
  return (
    <div className="rows">
      <Row title="Claude Code uses" note={limited ?? (main.id === 'claude' ? undefined : 'Claude Code does the work, with this AI behind it.')}>
        <Select label="Claude Code uses" value={value('provider', set.provider)} groups={groupsOf(providers)} onChange={(id) => pick('provider', id)} />
      </Row>
      {waiting('provider')}
      {[main, find(set.hermesProvider === 'same' ? null : set.hermesProvider), ...backups].some((p) => p?.id === 'claude') && claude}
      {main.id === 'claude'
        ? <><Row title="Model" note="Opus makes better videos. Sonnet uses less of your Claude plan."><Choices label="Animator" value={set.model} options={[{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }]} onChange={(model) => h.settings({ model })} /></Row><TaskModels p={main} /></>
        : main.ready && <><Model s={s} p={main} /><TaskModels p={main} />{again ? <Connect p={main} action="Save" onDone={() => setAgain(false)} /> : <div className="links"><button type="button" className="link small" onClick={() => setAgain(true)}>{main.kind === 'local' ? 'Check it again' : 'Change the key'}</button>{off(main)}</div>}</>}
      <Row title="Effort" note="How long it thinks. More takes longer and uses more."><Select label="Effort" value={set.effort} options={EFFORTS} onChange={(effort) => h.settings({ effort: effort as Effort })} /></Row>
      <Row title="Hermes uses">
        <Select label="Hermes uses" value={value('hermesProvider', set.hermesProvider)} options={[{ value: 'same', label: 'The same' }]} groups={groupsOf(providers)} onChange={(id) => pick('hermesProvider', id)} />
      </Row>
      {waiting('hermesProvider')}
      <Row title="Backups" note={backups.length ? 'They take over from the top while the AI above is at its limit or does not answer. As soon as your Claude plan has room again, the work goes back to it, even in the middle of a video.' : 'Take over while the first AI is at its limit or does not answer, and step back when it can work again. You can add several.'}>
        <Select label="Add a backup" value={pending?.slot === 'backup' ? pending.id : ''} options={[{ value: '', label: backups.length ? 'Add another' : 'Add a backup' }]} groups={groupsOf(providers.filter((p) => p.id !== set.provider && !backups.includes(p)))} onChange={(id) => pick('backup', id)} />
      </Row>
      {waiting('backup')}
      {backups.length > 0 && <ol className="backups" aria-label="Backups">
        {backups.map((p, n) => <li key={p.id} aria-label={p.name}>
          <Row title={`${n + 1}. ${p.name}`} note={!p.ready ? 'Not connected.' : rests(p) ?? (s.using.claude === p.id ? 'At work right now.' : undefined)}>
            {n > 0 && <Button kind="quiet" aria-label={`Move ${p.name} up`} onClick={() => order(backups.map((b, m) => (m === n - 1 ? p : m === n ? backups[n - 1] : b).id))}>Move up</Button>}
            <Button kind="quiet" aria-label={`Remove ${p.name} from the backups`} onClick={() => order(backups.filter((b) => b !== p).map((b) => b.id))}>Remove</Button>
          </Row>
          {p.id !== 'claude' && (p.ready ? <><Model s={s} p={p} /><TaskModels p={p} /><div className="links">{off(p)}</div></> : <Connect p={p} onDone={() => {}} />)}
        </li>)}
      </ol>}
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
