import type { ChannelDay } from '../../shared/types';
import { count, money } from './format';

export type Key = 'views' | 'minutes' | 'subscribers' | 'revenue';
export const MEASURES: { key: Key; name: string; value: (d: ChannelDay) => number; format: (n: number) => string }[] = [
  { key: 'views', name: 'Views', value: (d) => d.views, format: count },
  { key: 'minutes', name: 'Watch hours', value: (d) => d.minutes / 60, format: (n) => (n < 10 && n % 1 ? n.toFixed(1) : count(n)) },
  { key: 'subscribers', name: 'New subscribers', value: (d) => d.subscribers, format: count },
  { key: 'revenue', name: 'Revenue', value: (d) => d.revenue ?? 0, format: money },
];
