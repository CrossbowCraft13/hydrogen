export const count = (n: number) => n < 10_000 ? Math.round(n).toLocaleString('en-US') : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : 2 }).format(n);

export function ago(t: number, now = Date.now()): string {
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const days = Math.floor((t - start.getTime()) / 86_400_000);
  return days === 0 ? `today at ${time}` : days === 1 ? `tomorrow at ${time}` : `${d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })} at ${time}`;
}

/** How long something took, such as "0.4 s", "12 s" or "3 min 5 s". */
export function took(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${Math.round(s % 60)} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** Time that is left, rounded the way people say it. */
export function left(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 10) return `${m} min`;
  if (m < 60) return `${Math.round(m / 5) * 5} min`;
  const q = Math.round(m / 15) * 15;
  const [hours, rest] = [Math.floor(q / 60), q % 60];
  return m >= 60 * 10 ? `${Math.round(m / 60)} h` : rest ? `${hours} h ${rest} min` : `${hours} h`;
}
/** A running clock, such as "4:09" or "1:12:45". */
export function stopwatch(ms: number): string {
  const s = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
export const clock = (t: number) => new Date(t).toLocaleTimeString('en-GB');
export const size = (bytes: number) => bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`;
