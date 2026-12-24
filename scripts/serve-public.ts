// This process has no application boot, workspace routes, database or credentials.
// Only expose rendered files. A new file in the release is private by default.
const files = new Map([
  ['/', 'index.html'],
  ['/pricing', 'pricing/index.html'],
  ['/pricing/', 'pricing/index.html'],
  ['/api/plans', 'plans.json'],
  ['/site.css', 'site.css'],
  ['/favicon.svg', 'favicon.svg'],
  ['/favicon.ico', 'favicon.ico'],
  ['/og-image.svg', 'og-image.svg'],
  ['/robots.txt', 'robots.txt'],
  ['/install.sh', 'install.sh'],
  ['/sitemap.xml', 'sitemap.xml'],
  ['/llms.txt', 'llms.txt'],
  ['/map.svg', 'map.svg'],
  ['/spend.svg', 'spend.svg'],
  ['/telemetry.svg', 'telemetry.svg'],
  ['/sankey.svg', 'sankey.svg'],
])

export function servePublic(request: Request): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  const path = new URL(request.url).pathname
  const name = files.get(path)
  if (!name)
    return new Response('Not found', { status: 404 })
  const file = Bun.file(new URL(name, import.meta.url))
  return new Response(request.method === 'HEAD' ? null : file, {
    headers: {
      'Content-Type': file.type,
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

if (import.meta.main) {
  for (const name of files.values()) {
    if (!await Bun.file(new URL(name, import.meta.url)).exists())
      throw new Error(`Missing public asset ${name}`)
  }
  Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.PORT), fetch: servePublic })
}
