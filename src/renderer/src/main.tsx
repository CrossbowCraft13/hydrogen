import '@fontsource-variable/instrument-sans';
import { StrictMode, useCallback, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Backdrop } from './Backdrop';
import { useSnapshot } from './bridge';
import { Dashboard } from './Dashboard';
import { Glass } from './Glass';
import { Splash } from './Splash';
import { SingleWizard } from './Single';
import './styles.css';
import { themeOf, useMode, wear } from './themes/themes';
import { Wizard } from './Wizard';

function App() {
  const s = useSnapshot();
  const [splash, setSplash] = useState(true);
  const done = useCallback(() => setSplash(false), []);
  const set = s?.settings;
  const skin = themeOf(set?.skin).value;
  const mode = useMode(set?.theme);
  const glass = set?.glass ?? false;
  useLayoutEffect(() => wear(document.documentElement, skin, mode), [skin, mode]);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-glass', glass);
    document.documentElement.style.setProperty('--clear', String((set?.glassClear ?? 50) / 100));
  }, [glass, set?.glassClear]);
  return (
    <>
      <svg className="defs" aria-hidden="true"><linearGradient id="grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" className="grad-a" /><stop offset="1" className="grad-b" /></linearGradient></svg>
      {s && !splash && <Backdrop skin={skin} mode={mode} live={s.settings.liveBackground && s.settings.hardwareAcceleration} busy={s.channels.some((c) => c.percent !== null)} />}
      {glass && s?.settings.hardwareAcceleration && <Glass />}
      <div className="titlebar" />
      {splash || !s ? <Splash onDone={done} /> : <div className="page">{s.settings.onboarded ? <Dashboard s={s} /> : s.single ? <SingleWizard key={s.channelId} s={s} order={s.single} /> : <Wizard key={s.channelId} s={s} />}</div>}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
