/**
 * Stacks AI Provider Configuration (`stacks-ai`).
 * Powers Build Doctor v2, Natural-Language FinOps Copilot, and Post-Mortem drafting.
 */
export default {
  defaultDriver: (process.env.AI_DRIVER || 'anthropic') as 'anthropic' | 'openai' | 'ollama',
  redactSecretsBeforePrompt: true,
  drivers: {
    anthropic: {
      model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest',
      baseUrl: 'https://api.anthropic.com/v1',
    },
    openai: {
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
    },
    ollama: {
      model: process.env.OLLAMA_MODEL || 'llama3.2',
      baseUrl: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
    },
  },
} as const
