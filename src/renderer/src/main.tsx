import '@fontsource-variable/instrument-sans';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Backdrop } from './Backdrop';
import { useSnapshot } from './bridge';
import { Dashboard } from './Dashboard';
import { Splash } from './Splash';
import { SingleWizard } from './Single';
import './styles.css';
import { Wizard } from './Wizard';

function App() {
  const s = useSnapshot();
  const [splash, setSplash] = useState(true);
  const done = useCallback(() => setSplash(false), []);
  const { accent, theme } = s?.settings ?? {};
  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.accent = accent ?? 'blue';
      document.documentElement.dataset.theme = theme === 'dark' || (theme !== 'light' && dark.matches) ? 'dark' : 'light';
    };
    apply();
    dark.addEventListener('change', apply);
    return () => dark.removeEventListener('change', apply);
  }, [accent, theme]);
  return (
    <>
      <svg className="defs" aria-hidden="true"><linearGradient id="grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" className="grad-a" /><stop offset="1" className="grad-b" /></linearGradient></svg>
      {s && !splash && <Backdrop kind={s.settings.background} />}
      <div className="titlebar" />
      {splash || !s ? <Splash onDone={done} /> : <div className="page">{s.settings.onboarded ? <Dashboard s={s} /> : s.single ? <SingleWizard key={s.channelId} s={s} order={s.single} /> : <Wizard key={s.channelId} s={s} />}</div>}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
