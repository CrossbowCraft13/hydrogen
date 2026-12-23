import type { Accent, Background, FormatPref, Settings } from '../../shared/types';

export const ACCENTS: { value: Accent; label: string }[] = [
  { value: 'blue', label: 'Blue' }, { value: 'violet', label: 'Violet' }, { value: 'teal', label: 'Teal' },
  { value: 'rose', label: 'Rose' }, { value: 'amber', label: 'Amber' }, { value: 'graphite', label: 'Graphite' },
];
export const GRADIENTS: { value: Accent; label: string }[] = [
  { value: 'aurora', label: 'Aurora' }, { value: 'sunset', label: 'Sunset' }, { value: 'ocean', label: 'Ocean' },
  { value: 'orchid', label: 'Orchid' }, { value: 'ember', label: 'Ember' }, { value: 'neon', label: 'Neon' },
];
export const BACKGROUNDS: { value: Background; label: string; moving: boolean }[] = [
  { value: 'plain', label: 'Plain', moving: false }, { value: 'glow', label: 'Soft glow', moving: false }, { value: 'shapes', label: 'Neon shapes', moving: false }, { value: 'dots', label: 'Dot grid', moving: false },
  { value: 'neon', label: 'Floating neon', moving: true }, { value: 'aurora', label: 'Northern lights', moving: true }, { value: 'orbits', label: 'Orbits', moving: true }, { value: 'stars', label: 'Constellation', moving: true },
];
export const THEMES: { value: Settings['theme']; label: string }[] = [{ value: 'system', label: 'Match Windows' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }];
export const LANGUAGES: { value: Settings['language']; label: string }[] = [{ value: 'en-US', label: 'English (US)' }, { value: 'en-GB', label: 'English (UK)' }];
export const FORMATS: { value: FormatPref; label: string }[] = [{ value: 'auto', label: 'Automatic' }, { value: 'video', label: 'Videos' }, { value: 'short', label: 'Shorts' }, { value: 'both', label: 'Both' }];
export const RHYTHMS: { value: number | null; label: string }[] = [{ value: null, label: 'Automatic' }, { value: 1, label: 'Weekly' }, { value: 3, label: '3 a week' }, { value: 7, label: 'Daily' }];
export const MINUTES: { value: number | null; label: string }[] = [{ value: null, label: 'Automatic' }, { value: 1, label: '1 min' }, { value: 3, label: '3 min' }, { value: 5, label: '5 min' }, { value: 10, label: '10 min' }];
export const SECONDS: { value: number | null; label: string }[] = [{ value: null, label: 'Automatic' }, { value: 20, label: '20 s' }, { value: 40, label: '40 s' }, { value: 60, label: '60 s' }];
