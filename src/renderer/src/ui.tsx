import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

/** One proton, one electron. While something is being made, the electron moves. */
export function Mark({ size = 28, moving = false }: { size?: number; moving?: boolean }) {
  return (
    <svg className={`mark ${moving ? 'moving' : ''}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <circle className="nucleus" cx="50" cy="50" r="15" />
      <circle className="orbit" cx="50" cy="50" r="38" pathLength="100" />
      <g className="electron"><circle cx="50" cy="12" r="7.5" /></g>
    </svg>
  );
}

export function Button({ kind = 'plain', busy, children, ...p }: { kind?: 'main' | 'plain' | 'quiet' | 'danger'; busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...p} className={`button ${kind} ${p.className ?? ''}`} disabled={p.disabled || busy} aria-busy={busy || undefined}>{busy && <span className="spinner" aria-hidden="true" />}{children}</button>;
}

export function Choices<T extends string | number | null>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string; note?: string }[]; onChange: (v: T) => void;
}) {
  const big = options.some((o) => o.note);
  const box = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLElement>(null);
  useLayoutEffect(() => { // The highlight slides from the old choice to the new one.
    if (big) return;
    const put = (slide: boolean) => {
      const on = box.current?.querySelector<HTMLElement>('[aria-checked=true]');
      const t = thumb.current;
      if (!t) return;
      t.style.transition = slide ? '' : 'none';
      t.style.opacity = on ? '1' : '0';
      if (on) Object.assign(t.style, { width: `${on.offsetWidth}px`, height: `${on.offsetHeight}px`, transform: `translate(${on.offsetLeft}px, ${on.offsetTop}px)` });
    };
    put(Boolean(thumb.current?.style.width));
    let size = `${box.current!.offsetWidth}x${box.current!.offsetHeight}`;
    const watch = new ResizeObserver(() => { // Also when a panel that was still closed opens.
      const next = `${box.current?.offsetWidth}x${box.current?.offsetHeight}`;
      if (next !== size) { size = next; put(false); }
    });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, [value, big, options.length]);
  return (
    <div ref={box} className={big ? 'choices big' : 'choices'} role="radiogroup" aria-label={label}>
      {!big && <i className="thumb" ref={thumb} aria-hidden="true" />}
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>
          <span className="choice-name">{o.label}</span>{o.note && <span className="choice-note">{o.note}</span>}
        </button>
      ))}
    </div>
  );
}

export function Row({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <div className="row"><div><div className="row-title">{title}</div>{note && <div className="row-note">{note}</div>}</div><div className="row-control">{children}</div></div>;
}

export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return <button type="button" role="switch" className="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}><i /></button>;
}

/** A list that opens. For choices with too many options to show at once. */
export function Select({ label, value, options = [], groups = [], disabled, onChange }: {
  label: string; value: string; options?: { value: string; label: string }[]; groups?: { label: string; options: { value: string; label: string }[] }[]; disabled?: boolean; onChange: (v: string) => void;
}) {
  const item = (o: { value: string; label: string }) => <option key={o.value} value={o.value}>{o.label}</option>;
  return <span className="select"><select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>{options.map(item)}{groups.map((g) => <optgroup key={g.label} label={g.label}>{g.options.map(item)}</optgroup>)}</select><Icon name="down" /></span>;
}

export function Problem({ text }: { text: string }) { return text ? <p className="problem" role="alert">{text}</p> : null; }

/** A small panel under a button. Escape and a click outside close it. */
export function usePopover(onClose?: () => void) {
  const [open, set] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const setOpen = (v: boolean) => { if (open && !v) onClose?.(); set(v); };
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', out); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', out); removeEventListener('keydown', esc); };
  });
  return { open, setOpen, box };
}

/** A panel over the page. Escape and a click outside close it. */
export function Sheet({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className={`sheet ${wide ? 'wide' : ''}`} aria-label={title} onClose={onClose} onMouseDown={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="sheet-body">
        <header><h2>{title}</h2><button type="button" className="icon-button" aria-label="Close" onClick={() => ref.current?.close()}><Icon name="close" /></button></header>
        {children}
      </div>
    </dialog>
  );
}

const PATHS = {
  alert: 'M12 4.500l8.500 15h-17zM12 10.500v4M12 17v.200', close: 'M6 6l12 12M18 6L6 18', bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20.5h4', gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4.5v5M8 14.5v5',
  play: 'M8 5.5v13l10.5-6.5L8 5.5z', pause: 'M8.5 6v12M15.5 6v12', check: 'M5 12.5l4.5 4.5L19 7.5', back: 'M14.5 6l-6 6 6 6', refresh: 'M19 12a7 7 0 1 1-2-4.9M19 4v4h-4', plus: 'M12 5.5v13M5.500 12h13',
  film: 'M4.500 6h15v12h-15ZM8.500 6v12M15.500 6v12M4.500 12h15', picture: 'M4.500 5.500h15v13h-15ZM4.500 15.500l4.500-4.500 4 4 2.500-2.500 4 4M15 9.200v.200', sound: 'M9 17.500V6.500l9-2v11M9 17.500a2.300 2.300 0 1 1-4.600 0a2.300 2.300 0 0 1 4.600 0M18 15.500a2.300 2.300 0 1 1-4.600 0a2.300 2.300 0 0 1 4.600 0', download: 'M12 4.500v10.500M7.500 11l4.500 4.500 4.500-4.500M5 19.500h14',
  power: 'M12 3.500v8.500M7.200 6.600a7.500 7.500 0 1 0 9.600 0', down: 'M7 10l5 5 5-5', trash: 'M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7M10.500 10.500v5.500M13.500 10.500v5.500',
  grid: 'M4.500 4.500h6v6h-6ZM13.500 4.500h6v6h-6ZM4.500 13.500h6v6h-6ZM13.500 13.500h6v6h-6Z', nudge: 'M4 12h9M10 8l4 4-4 4M18 5.500c2 4 2 9 0 13',
  chat: 'M6.500 5h11A2.500 2.500 0 0 1 20 7.500v6a2.500 2.500 0 0 1-2.500 2.500H12l-4.500 3.500V16h-1A2.500 2.500 0 0 1 4 13.500v-6A2.500 2.500 0 0 1 6.500 5ZM8.500 9h7M8.500 12h4',
  spark: 'M12 4c.8 5 3 7.200 8 8-5 .8-7.200 3-8 8-.8-5-3-7.200-8-8 5-.8 7.200-3 8-8Z', phone: 'M8 3.500h8a1.500 1.500 0 0 1 1.500 1.500v14a1.500 1.500 0 0 1-1.500 1.500H8A1.500 1.500 0 0 1 6.500 19V5A1.500 1.500 0 0 1 8 3.500ZM11 17.500h2', screen: 'M4 5h16v11H4ZM9 20h6M12 16v4',
  style: 'M12 4a8 8 0 1 0 0 16c1.500 0 2.100-1.100 1.600-2.300-.6-1.500.4-2.700 2-2.700h1.900A2.500 2.500 0 0 0 20 12.500C20 7.700 16.500 4 12 4zM7.900 12.500v.1M9.700 8.500v.1M14.300 8.500v.1',
};
export type IconName = keyof typeof PATHS;
export function Icon({ name }: { name: IconName }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}
