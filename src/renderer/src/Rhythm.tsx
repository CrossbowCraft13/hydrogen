import type { Settings } from '../../shared/types';
import { h } from './bridge';
import { FORMATS, MINUTES, RHYTHMS, SECONDS } from './options';
import { Choices, Row, Switch } from './ui';

/** What and how often to post. Shown once in setup and again in settings. */
export function Rhythm({ s }: { s: Settings }) {
  const set = (p: Partial<Settings>) => void h.settings(p);
  return (
    <div className="rows">
      <Row title="Make"><Choices label="Make" value={s.format} options={FORMATS} onChange={(format) => set({ format })} /></Row>
      <Row title="Post" note={s.postsPerWeek === 7 ? 'The next video is begun right after the last one.' : 'The next video is begun when the last one has two days of results.'}><Choices label="Post" value={s.postsPerWeek} options={RHYTHMS} onChange={(postsPerWeek) => set({ postsPerWeek })} /></Row>
      {s.format !== 'short' && <Row title="Video length"><Choices label="Video length" value={s.videoMinutes} options={MINUTES} onChange={(videoMinutes) => set({ videoMinutes })} /></Row>}
      {s.format !== 'video' && <Row title="Short length"><Choices label="Short length" value={s.shortSeconds} options={SECONDS} onChange={(shortSeconds) => set({ shortSeconds })} /></Row>}
      <Row title="Real footage" note="Claude may put short pieces of real footage into a video, downloaded with yt-dlp. Only public domain, CC0 and CC BY, without the sound, and with credits in the description.">
        <Switch label="Real footage" on={s.footage} onChange={(footage) => set({ footage })} />
      </Row>
      <Row title="Made for kids" note="US law requires this answer from you. Channels for children have no comments and earn less from ads.">
        <Switch label="Made for kids" on={s.madeForKids} onChange={(madeForKids) => set({ madeForKids })} />
      </Row>
    </div>
  );
}
