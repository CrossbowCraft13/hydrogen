import '@fontsource-variable/instrument-sans';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useSnapshot } from './bridge';
import { Dashboard } from './Dashboard';
import { Splash } from './Splash';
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
      <div className="titlebar" />
      {splash || !s ? <Splash onDone={done} /> : <div className="page">{s.settings.onboarded ? <Dashboard s={s} /> : <Wizard s={s} />}</div>}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
