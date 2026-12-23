import { useEffect } from 'react';

const LENGTH = 2600;

/** The start: a nucleus appears, its electron draws the orbit, and the name follows. */
export function Splash({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = setTimeout(onDone, still ? 700 : LENGTH);
    const skip = () => onDone();
    addEventListener('keydown', skip);
    return () => { clearTimeout(t); removeEventListener('keydown', skip); };
  }, [onDone]);
  return (
    <div className="splash" onClick={onDone} role="img" aria-label="Hydrogen">
      <svg width="132" height="132" viewBox="0 0 100 100" className="splash-mark">
        <circle className="nucleus" cx="50" cy="50" r="15" />
        <circle className="orbit" cx="50" cy="50" r="38" pathLength="100" transform="rotate(-90 50 50)" />
        <g className="electron"><circle cx="50" cy="12" r="7.5" /></g>
      </svg>
      <div className="splash-name" aria-hidden="true">{[...'Hydrogen'].map((c, i) => <span key={i} style={{ animationDelay: `${1150 + i * 45}ms` }}>{c}</span>)}</div>
    </div>
  );
}
