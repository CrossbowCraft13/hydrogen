import { useEffect, useState } from 'react';
import type { Settings, Skin } from '../../../shared/types';

/** What a theme is made of in light or in dark: the two ends of its gradient, a third color for its background, and the surfaces. */
export interface Colors { accent: string; accent2: string; extra: string; bg: string; raise: string; sink: string; line: string }
export interface Theme { value: Skin; label: string; light: Colors; dark: Colors }

const set = (accent: string, accent2: string, extra: string, bg: string, raise: string, sink: string, line: string): Colors => ({ accent, accent2, extra, bg, raise, sink, line });

export const THEMES: Theme[] = [
  { value: 'hydrogen', label: 'Hydrogen', light: set('#2b63e3', '#6d4bdc', '#0f8fb8', '#f5f7fb', '#ffffff', '#ebeff6', '#dae0ea'), dark: set('#7ba2ff', '#ab95ff', '#5fd3f0', '#0d1016', '#171b23', '#1f2530', '#2b323f') },
  { value: 'aurora', label: 'Aurora', light: set('#0a7a62', '#5a48d6', '#12a5a0', '#f3f9f7', '#ffffff', '#e5efec', '#d6e3df'), dark: set('#4fd8b0', '#a99bff', '#3fb6e8', '#0a1214', '#131d20', '#1e2d31', '#2a3c40') },
  { value: 'ocean', label: 'Ocean', light: set('#0b6fae', '#3a4fd0', '#0a8f9c', '#f1f8fc', '#ffffff', '#e2eef5', '#d2e1eb'), dark: set('#54cdf5', '#8fa6ff', '#3fe0cf', '#08121a', '#111e29', '#1e3040', '#2b4152') },
  { value: 'sunset', label: 'Sunset', light: set('#c23a2b', '#b0318f', '#d9822b', '#fdf6f2', '#ffffff', '#f7ece6', '#ebdad2'), dark: set('#ff9d6b', '#ff86c0', '#ffc46b', '#160e14', '#221820', '#2e212b', '#40303b') },
  { value: 'ember', label: 'Ember', light: set('#a85208', '#bd2f3f', '#d99a1c', '#fcf7f0', '#ffffff', '#f3eadd', '#e8dccb'), dark: set('#ffc24d', '#ff8f7d', '#ff6b3d', '#130e0b', '#1f1814', '#2b221c', '#3d3128') },
  { value: 'orchid', label: 'Orchid', light: set('#8a3fd1', '#c22f7d', '#5b5fe0', '#faf6fd', '#ffffff', '#f0e8f6', '#e4d9ec'), dark: set('#c59bff', '#ff92c8', '#8f9bff', '#130e18', '#1e1826', '#292133', '#3a3046') },
  { value: 'neon', label: 'Neon', light: set('#0a7488', '#a628b8', '#4f63e0', '#f5f7fa', '#ffffff', '#e8ecf2', '#d9dfe8'), dark: set('#3fe6f0', '#f78bff', '#8d8bff', '#0a0b14', '#141624', '#1d2031', '#2b2f45') },
  { value: 'cosmos', label: 'Cosmos', light: set('#5348d8', '#9a34b4', '#2f7fd6', '#f6f6fd', '#ffffff', '#eae9f6', '#dcdbec'), dark: set('#a49bff', '#7fd0ff', '#ff9ad5', '#090a14', '#141524', '#1d1f32', '#2c2e47') },
  { value: 'graphite', label: 'Graphite', light: set('#434b56', '#6b7480', '#8a94a1', '#f7f8f9', '#ffffff', '#eceef0', '#dfe2e6'), dark: set('#b9c1cb', '#e3e8ee', '#7d8794', '#0f1114', '#181b1f', '#20242a', '#2c3138') },
];

export const themeOf = (skin: Skin | undefined): Theme => THEMES.find((t) => t.value === skin) ?? THEMES[0];

const pictures = import.meta.glob<string>('./*.webp', { eager: true, query: '?url', import: 'default' });
/** The theme's background as a picture, made by scripts/theme-pictures.mjs. The moving one starts from the same moment. */
export const pictureOf = (skin: Skin, mode: 'light' | 'dark', small = false): string => pictures[`./${skin}-${mode}${small ? '-small' : ''}.webp`] ?? '';

/** Light or dark, following Windows when the owner wants that. */
export function useMode(theme: Settings['theme'] | undefined): 'light' | 'dark' {
  const [system, set] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const change = () => set(dark.matches);
    dark.addEventListener('change', change);
    return () => dark.removeEventListener('change', change);
  }, []);
  return theme === 'dark' || (theme !== 'light' && system) ? 'dark' : 'light';
}

/** Puts the theme's colors on the page. Everything else is worked out from them in styles.css. */
export function wear(el: HTMLElement, skin: Skin | undefined, mode: 'light' | 'dark') {
  const t = themeOf(skin);
  const c = t[mode];
  el.dataset.skin = t.value;
  el.dataset.theme = mode;
  for (const [k, v] of Object.entries({ '--accent': c.accent, '--accent-2': c.accent2, '--bg': c.bg, '--raise': c.raise, '--sink': c.sink, '--line': c.line })) el.style.setProperty(k, v);
}
