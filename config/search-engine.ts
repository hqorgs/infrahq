/**
 * Stacks Search Engine Configuration (`stacks-search-engine`, `#556`).
 * Uses SearchHQ by default for global Cmd+K search across Projects, Servers,
 * Deployments, Docs, Blueprints, and Audit Logs, falling back cleanly when offline.
 */
export default {
  driver: (process.env.SEARCH_ENGINE_DRIVER || 'searchhq') as 'searchhq' | 'meilisearch' | 'algolia' | 'opensearch',
  searchhq: {
    url: process.env.SEARCHHQ_URL || 'https://searchhq.org',
    apiKey: process.env.SEARCHHQ_KEY || '',
    readKey: process.env.SEARCHHQ_READ_KEY || '',
    indexPrefix: process.env.SEARCHHQ_INDEX_PREFIX || 'infrahq_',
  },
  meilisearch: {
    host: process.env.MEILISEARCH_HOST || 'http://127.0.0.1:7700',
    apiKey: process.env.MEILISEARCH_KEY || '',
  },
} as const
