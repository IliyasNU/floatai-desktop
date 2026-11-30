/** Provider presets. Every preset speaks the OpenAI Chat Completions format; "custom" takes any such address. */
export interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  /** Whether a key is needed. Local servers often work without one. */
  needsKey: boolean;
  note?: string;
}

export const PROVIDERS: readonly ProviderPreset[] = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', needsKey: true },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  { id: 'gemini', label: 'Google Gemini (совместимый режим)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', needsKey: true, note: 'Модели DeepSeek могут не принимать изображения' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', needsKey: true },
  { id: 'ollama', label: 'Ollama (на этом компьютере)', baseUrl: 'http://localhost:11434/v1', needsKey: false },
  { id: 'lmstudio', label: 'LM Studio (на этом компьютере)', baseUrl: 'http://localhost:1234/v1', needsKey: false },
  { id: 'custom', label: 'Другой OpenAI-совместимый', baseUrl: '', needsKey: true },
];

export function presetById(id: string): ProviderPreset {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1]!;
}
