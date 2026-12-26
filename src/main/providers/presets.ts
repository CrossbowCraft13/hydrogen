import type { ProviderId, ProviderView, Task } from '../../shared/types';

/** An AI that can stand behind Claude Code and Hermes. The makers allow other apps to use them. The one exception carries a warning. */
export interface Preset {
  id: ProviderId; name: string; note: string;
  kind: Exclude<ProviderView['kind'], 'subscription'>;
  /** Chat completions in OpenAI's form. Every provider here has them, and Hermes uses them. */
  openai: string;
  /** Messages in Anthropic's form, for providers that offer them. The others are translated by the relay. */
  anthropic?: string;
  keyPage?: string;
  /** Shares its key with another entry. */
  keyOf?: ProviderId;
  /** Model names to look for when Hydrogen chooses, best first. */
  prefer: RegExp[];
  /** Tasks that another model of this AI does better or faster than the main one, best first. Each is tried out before it is used. */
  share?: Partial<Record<Task, RegExp[]>>;
  /** Only these models are offered. */
  only?: RegExp;
  /** OpenAI's newer models want the length limit under another name. */
  newLimit?: boolean;
  /** Accepts reasoning_effort. */
  effort?: boolean;
  /** What the owner has to know before choosing it. */
  warning?: string;
  /** No model takes pictures, whatever the list of models says. */
  blind?: boolean;
  /** The largest request in bytes. Longer ones lose their beginning without an error, so they are shortened here. */
  most?: number;
  /** How long to wait after "too many requests" when no time is given. */
  pause?: number;
}

export const PRESETS: Preset[] = [
  {
    id: 'openrouter-free', name: 'OpenRouter, free models', kind: 'free', keyOf: 'openrouter', note: 'A free account is enough. There is a daily limit, and the videos are simpler.',
    openai: 'https://openrouter.ai/api/v1', anthropic: 'https://openrouter.ai/api', keyPage: 'https://openrouter.ai/settings/keys', only: /:free$/, prefer: [/qwen/i, /glm/i, /kimi/i, /gemma/i, /gpt-oss/i],
    share: { build: [/kimi/i, /coder/i, /mimo/i, /deepseek/i], quick: [/flash|mini|nano|lite/i, /gpt-oss-20b/i] },
  },
  {
    id: 'gemini', name: 'Google Gemini', kind: 'free', note: 'Has a free level with a daily limit. More with a paid account.', effort: true,
    openai: 'https://generativelanguage.googleapis.com/v1beta/openai', keyPage: 'https://aistudio.google.com/apikey', only: /gemini/i, prefer: [/gemini-[\d.]+-pro(?!.*(image|tts|live))/i, /gemini-[\d.]+-flash$/i, /flash/i], share: { quick: [/gemini-[\d.]+-flash$/i, /flash/i] },
  },
  {
    id: 'deepai', name: 'DeepAI Gateway', kind: 'free', note: 'Free and without a daily limit. It cannot see pictures, so the videos are simpler. Sign in with Google or Apple on the page that opens, create a key there, and paste it here.',
    warning: 'DeepAI does not allow other apps to use it like this. It could block your account, and this can stop working at any time. Use an account you can do without.',
    openai: 'http://127.0.0.1:8787/v1', prefer: [/glm/i, /deepseek/i, /mimo/i, /gpt/i], blind: true, most: 180_000, pause: 5 * 60_000,
    // GLM is good at long work with many steps, MiMo at code that makes pictures, and DeepSeek is the fastest.
    share: { build: [/kimi/i, /mimo/i, /deepseek/i], quick: [/deepseek/i, /flash|mini/i] },
  },
  {
    id: 'ollama', name: 'Ollama', kind: 'local', note: 'Runs on this computer. Free and without a limit, but it needs a strong graphics card.',
    openai: 'http://127.0.0.1:11434/v1', anthropic: 'http://127.0.0.1:11434', prefer: [/qwen.*(coder|vl)/i, /qwen/i, /gemma/i, /gpt-oss/i, /glm/i, /devstral|mistral/i, /llama/i],
  },
  {
    id: 'lmstudio', name: 'LM Studio', kind: 'local', note: 'Runs on this computer. Free and without a limit, but it needs a strong graphics card.',
    openai: 'http://127.0.0.1:1234/v1', prefer: [/qwen.*(coder|vl)/i, /qwen/i, /gemma/i, /gpt-oss/i, /glm/i, /devstral|mistral/i, /llama/i],
  },
  { id: 'anthropic', name: 'Claude API', kind: 'key', note: 'Claude without a plan, paid for what you use.', openai: 'https://api.anthropic.com/v1', anthropic: 'https://api.anthropic.com', keyPage: 'https://console.anthropic.com/settings/keys', only: /^claude/, prefer: [/opus/, /sonnet/], share: { quick: [/sonnet/] } },
  { id: 'openai', name: 'OpenAI', kind: 'key', note: 'Paid for what you use.', openai: 'https://api.openai.com/v1', keyPage: 'https://platform.openai.com/api-keys', newLimit: true, effort: true, only: /^(gpt-[5-9]|o\d)/, prefer: [/^gpt-[\d.]+$/, /^gpt-[\d.]+-codex/, /^gpt-/], share: { quick: [/^gpt-[\d.]+-mini$/] } },
  { id: 'openrouter', name: 'OpenRouter', kind: 'key', note: 'Hundreds of models with one key, paid for what you use.', openai: 'https://openrouter.ai/api/v1', anthropic: 'https://openrouter.ai/api', keyPage: 'https://openrouter.ai/settings/keys', prefer: [/^anthropic\/claude-opus/, /^anthropic\/claude-sonnet/, /^anthropic\//], share: { quick: [/^anthropic\/claude-sonnet/] } },
  { id: 'deepseek', name: 'DeepSeek', kind: 'key', note: 'Low prices.', openai: 'https://api.deepseek.com/v1', anthropic: 'https://api.deepseek.com/anthropic', keyPage: 'https://platform.deepseek.com/api_keys', prefer: [/flash/, /pro/, /chat/] },
  { id: 'zai', name: 'Z.ai GLM', kind: 'key', note: 'Low prices.', openai: 'https://api.z.ai/api/paas/v4', anthropic: 'https://api.z.ai/api/anthropic', keyPage: 'https://z.ai/manage-apikey/apikey-list', only: /^glm/i, prefer: [/^glm-[\d.]+$/i] },
  { id: 'kimi', name: 'Kimi', kind: 'key', note: 'Paid for what you use.', openai: 'https://api.moonshot.ai/v1', anthropic: 'https://api.moonshot.ai/anthropic', keyPage: 'https://platform.moonshot.ai/console/api-keys', prefer: [/^kimi-k[\d.]+$/i, /^kimi/i] },
  { id: 'xai', name: 'xAI Grok', kind: 'key', note: 'Paid for what you use.', openai: 'https://api.x.ai/v1', keyPage: 'https://console.x.ai', only: /^grok/i, prefer: [/^grok-[\d.]+$/i, /^grok/i] },
  { id: 'groq', name: 'Groq', kind: 'key', note: 'Very fast. Its free level is too small for videos.', openai: 'https://api.groq.com/openai/v1', keyPage: 'https://console.groq.com/keys', prefer: [/kimi/i, /gpt-oss-120b/i, /qwen/i, /llama/i] },
  { id: 'mistral', name: 'Mistral', kind: 'key', note: 'Paid for what you use.', openai: 'https://api.mistral.ai/v1', keyPage: 'https://console.mistral.ai/api-keys', prefer: [/^mistral-large-latest/i, /^mistral-medium-latest/i, /^devstral/i] },
  { id: 'custom', name: 'Another address', kind: 'custom', note: 'Any service or program that speaks the OpenAI chat form.', openai: '', prefer: [/./] },
];

export const preset = (id: ProviderId) => PRESETS.find((p) => p.id === id) ?? null;

export interface ListedModel { id: string; created?: number; context?: number; sees?: boolean; tools?: boolean; /** false costs extra. */ free?: boolean }

/** The last one is Hydrogen's own second name for a local model. */
const NOT_CHAT = /embed|whisper|tts|speech|audio|transcri|moderation|rerank|dall-e|imagen?-|-image|guard|realtime|live|ocr|video|veo|lyria|robotics|computer-use|^hydrogen-/i;

/** Puts the models that suit the work first. Pictures matter most: Claude checks its own frames. */
export function rank(p: Preset, models: ListedModel[]): ListedModel[] {
  const usable = models.filter((m) => !NOT_CHAT.test(m.id) && (!p.only || p.only.test(m.id)) && m.tools !== false && m.free !== false);
  const place = (m: ListedModel) => { const i = p.prefer.findIndex((r) => r.test(m.id)); return i < 0 ? p.prefer.length : i; };
  // Compares version numbers as numbers, so 5.10 comes before 5.9.
  const newer = (a: ListedModel, b: ListedModel) => (b.created ?? 0) - (a.created ?? 0) || b.id.localeCompare(a.id, 'en', { numeric: true });
  const large = (m: ListedModel) => (m.context === undefined || m.context >= 100_000 ? 0 : 1);
  return [...usable].sort((a, b) => Number(b.sees ?? false) - Number(a.sees ?? false) || large(a) - large(b) || place(a) - place(b) || newer(a, b));
}
