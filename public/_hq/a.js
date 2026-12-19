/* InfraHQ First-Party AnalyticsHQ Proxy */
(function () {
  if (typeof navigator !== 'undefined' && navigator.doNotTrack === '1') return
  const s = typeof document !== 'undefined' ? document.currentScript : null
  const id = s && s.getAttribute('data-site')
  if (!id) return
  fetch('/api/self/telemetry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'page.view', source: 'web', meta: { siteId: id, path: location.pathname } }),
    keepalive: true,
  }).catch(function () {})
})()
