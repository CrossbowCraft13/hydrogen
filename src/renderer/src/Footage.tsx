import type { Settings } from '../../shared/types';
import { h } from './bridge';
import { Choices, Icon, Row, Switch } from './ui';

type From = 'no' | Settings['footageFrom'];
const WHICH: { value: From; label: string; note: string }[] = [
  { value: 'free', label: 'Free to reuse', note: 'Public domain, CC0 and CC BY, from Wikimedia Commons and YouTube. Hydrogen checks the licence before every download.' },
  { value: 'any', label: 'Anything', note: 'Every public website, whatever the licence. You answer for the rights.' },
  { value: 'no', label: 'None', note: 'Everything is animated.' },
];
const AMOUNT: { value: Settings['footageAmount']; label: string }[] = [{ value: 'little', label: 'Little' }, { value: 'some', label: 'Some' }, { value: 'lots', label: 'A lot' }];
const LOOK: { value: Settings['footageLook']; label: string }[] = [{ value: 'edited', label: 'Worked in' }, { value: 'plain', label: 'As it is' }];
const CREDIT: { value: Settings['footageCredit']; label: string }[] = [{ value: 'none', label: 'None' }, { value: 'short', label: 'Short' }, { value: 'full', label: 'Full' }, { value: 'screen', label: 'On screen too' }];

const AMOUNTS = { little: 'One or two short moments.', some: 'Where the real thing shows more than an animation. At most a third of the video.', lots: 'It carries the video. YouTube may count that as reused content, which it does not pay for, even with permission.' };
const LOOKS = { edited: 'Cropped, colored to match, with words and animation.', plain: 'Only cut to the right moment.' };
const credit = (s: Settings) => (s.footageCredit === 'none' ? (s.footageFrom === 'free' ? 'Nobody is named. Only footage that asks for no credit is used: public domain and CC0.' : 'Nobody is named.')
  : { short: 'Name and link, in one line of the description.', full: 'Title, name, licence and link, in the description.', screen: 'All of that in the description, and the name in the picture.' }[s.footageCredit]);

/** Which real footage may be used, how, and with how much credit. For a channel, or for one single video, which has its own list of programs to turn it off. */
export function Footage({ s, single = false }: { s: Settings; single?: boolean }) {
  const set = (p: Partial<Settings>) => void h.settings(p);
  const on = single || s.footage;
  return <>
    <Choices<From> label="Real footage" value={on ? s.footageFrom : 'no'} options={single ? WHICH.slice(0, 2) : WHICH} onChange={(v) => set(v === 'no' ? { footage: false } : { ...(single ? {} : { footage: true }), footageFrom: v })} />
    {on && s.footageFrom === 'any' && <p className="caution footage-note"><Icon name="alert" /><span>Most videos belong to someone. {single ? 'If you post yours, that person' : 'That person'} can take the income of your video, have it removed, or give your channel a copyright strike. Three strikes can end a channel. A credit does not change that.</span></p>}
    {on && <div className="rows">
      <Row title="How much" note={AMOUNTS[s.footageAmount]}><Choices label="How much footage" value={s.footageAmount} options={AMOUNT} onChange={(footageAmount) => set({ footageAmount })} /></Row>
      <Row title="How it is shown" note={LOOKS[s.footageLook]}><Choices label="How footage is shown" value={s.footageLook} options={LOOK} onChange={(footageLook) => set({ footageLook })} /></Row>
      <Row title="Keep its sound" note={s.footageSound ? 'Music in it is what gets claimed most often.' : 'Only your own music, voice and effects are heard.'}><Switch label="Keep its sound" on={s.footageSound} onChange={(footageSound) => set({ footageSound })} /></Row>
      <Row title="Credit" note={credit(s)}><Choices label="Credit" value={s.footageCredit} options={CREDIT} onChange={(footageCredit) => set({ footageCredit })} /></Row>
    </div>}
  </>;
}
