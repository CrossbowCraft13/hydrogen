import { contextBridge, ipcRenderer } from 'electron';
import { API_NAMES } from '../shared/api';

const api = Object.fromEntries(API_NAMES.map((name) => [name, async (...args: unknown[]) => {
  const r = await ipcRenderer.invoke('api', name, args);
  if (r.error) throw new Error(r.error);
  return r.value;
}]));

contextBridge.exposeInMainWorld('hydrogen', {
  ...api,
  platform: process.platform,
  onState: (f: (s: unknown) => void) => {
    const h = (_e: unknown, s: unknown) => f(s);
    ipcRenderer.on('state', h);
    return () => { ipcRenderer.off('state', h); };
  },
});
