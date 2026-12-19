/**
 * Community Marketplace Blueprint Scaffolder (`buddy make:blueprint`, `#642`).
 */
import { defineCommand, log } from '@stacksjs/cli'

export function scaffoldCommunityBlueprint(input: { slug: string, name: string, image: string, category?: string }) {
  const cleanSlug = input.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  return {
    slug: cleanSlug,
    name: input.name,
    category: input.category || 'DevTools',
    image: input.image,
    recommendedServer: 'cax11',
    monthlyHetznerUsd: 4,
    healthcheckPath: '/healthz',
    autoIncludes: ['postgres', 'tls', 'encrypted-backups'],
  }
}

export default defineCommand({
  name: 'make:blueprint',
  description: 'Scaffold a validated 1-click Marketplace Blueprint JSON manifest for PR submission',
  handle() {
    const slug = process.argv[3] || 'my-app'
    log.info(JSON.stringify(scaffoldCommunityBlueprint({ slug, name: slug, image: `ghcr.io/org/${slug}:latest` }), null, 2))
  },
})
