import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../shared/api';
import type { Snapshot } from '../../shared/types';

declare global {
  interface Window { hydrogen: Api & { platform: string; onState: (f: (s: Snapshot) => void) => () => void } }
}

export const h = window.hydrogen;

export function useSnapshot(): Snapshot | null {
  const [s, set] = useState<Snapshot | null>(null);
  useEffect(() => { void h.state().then(set); return h.onState(set); }, []);
  return s;
}

/** Runs something the owner asked for, and holds its progress and its error message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try { await work(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  }, []);
  return { busy, error, run, clear: () => setError('') };
}
