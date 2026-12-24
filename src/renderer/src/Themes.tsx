import { useEffect, useRef, useState } from 'react';
import type { Settings } from '../../shared/types';
import { h } from './bridge';
import { APPEARANCES } from './options';
import { pictureOf, THEMES, useMode } from './themes/themes';
import { Choices, Row, Switch } from './ui';

export function ThemePicker({ s }: { s: Settings }) {
  const mode = useMode(s.theme);
  return (
    <div className="themes" role="radiogroup" aria-label="Theme">{THEMES.map((t) => (
      <button key={t.value} type="button" role="radio" aria-checked={s.skin === t.value} onClick={() => h.settings({ skin: t.value })}>
        <span className="theme-picture"><img src={pictureOf(t.value, mode, true)} alt="" /><i style={{ background: `linear-gradient(120deg, ${t[mode].accent}, ${t[mode].accent2})` }} /></span>
        <b>{t.label}</b>
      </button>
    ))}</div>
  );
}

/** `short` is for the setup, which only asks what cannot wait. */
export function ThemeRows({ s, short }: { s: Settings; short?: boolean }) {
  const set = h.settings;
  return <>
    <Row title="Appearance"><Choices label="Appearance" value={s.theme} options={APPEARANCES} onChange={(theme) => set({ theme })} /></Row>
    {!short && <Row title="Live background" note={s.hardwareAcceleration ? 'It stands still while you work in another window.' : 'Needs hardware acceleration.'}>
      <Switch label="Live background" on={s.liveBackground} onChange={(liveBackground) => set({ liveBackground })} />
    </Row>}
    <Row title="Liquid glass" note="Panels let the background through and bend it at their edges.">
      <Switch label="Liquid glass" on={s.glass} onChange={(glass) => set({ glass })} />
    </Row>
    {s.glass && <Row title="Transparency"><Clearness value={s.glassClear} /></Row>}
  </>;
}

/** Shows on the page while it is dragged, and is saved shortly after. */
function Clearness({ value }: { value: number }) {
  const [at, setAt] = useState(value);
  const save = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<number | null>(null);
  const keep = () => { clearTimeout(save.current); if (latest.current !== null) void h.settings({ glassClear: latest.current }); latest.current = null; };
  useEffect(() => { if (latest.current === null) setAt(value); }, [value]);
  useEffect(() => keep, []);
  return <input type="range" className="slider" aria-label="Transparency" aria-valuetext={`${at}%`} min={0} max={100} step={5} value={at} style={{ '--at': `${at}%` } as React.CSSProperties} onChange={(e) => {
    const n = Number(e.target.value);
    setAt(n);
    latest.current = n;
    document.documentElement.style.setProperty('--clear', String(n / 100));
    clearTimeout(save.current);
    save.current = setTimeout(keep, 250);
  }} />;
}
