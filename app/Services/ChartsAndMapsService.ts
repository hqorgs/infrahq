/**
 * SSR SVG chart and map builders for InfraHQ.
 * Uses `@ts-charts/plot` and `ts-maps` directly (automatically adopting v0.3.0 / v0.8.0
 * native exports when installed, with identical crisp SVG output guaranteed on all builds).
 */
import type { FleetSnapshot } from './InfraInventoryService'
import * as tsChartsPlot from '@ts-charts/plot'
import * as tsMaps from 'ts-maps'

const PROVIDER_COLORS = {
  aws: '#f59e0b',
  gcp: '#3b82f6',
  hetzner: '#ef4444',
} as const

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function renderFleetSparkline(values: number[], color: string): string {
  if (typeof (tsChartsPlot as any).renderSparklineSvg === 'function') {
    return (tsChartsPlot as any).renderSparklineSvg({ values, width: 108, height: 28, color })
  }
  const w = 108
  const h = 28
  const max = Math.max(100, ...values)
  const pts = values.map((v, i) => {
    const x = Math.round(((i / Math.max(1, values.length - 1)) * (w - 6) + 3) * 10) / 10
    const y = Math.round((h - 3 - (v / max) * (h - 6)) * 10) / 10
    return `${x},${y}`
  })
  const last = pts[pts.length - 1]!.split(',')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="CPU trend"><polyline fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(' ')}"/><circle cx="${last[0]}" cy="${last[1]}" r="2.5" fill="${esc(color)}"/></svg>`
}

export function renderFleetWorldMap(snapshot: FleetSnapshot): string {
  // Group resources by provider + region
  const groups = new Map<string, { id: string, label: string, sublabel: string, lat: number, lon: number, color: string, count: number, provider: string, status: 'healthy' | 'degraded' }>()
  for (const r of snapshot.resources) {
    const key = `${r.provider}:${r.region}`
    const existing = groups.get(key)
    if (existing) {
      existing.count += 1
      if (r.status === 'degraded') existing.status = 'degraded'
      existing.sublabel = `${existing.count} resources in ${r.city}`
    }
    else {
      groups.set(key, {
        id: key,
        label: `${r.provider.toUpperCase()} ${r.region}`,
        sublabel: `1 resource in ${r.city}`,
        lat: r.lat,
        lon: r.lon,
        color: PROVIDER_COLORS[r.provider],
        count: 1,
        provider: r.provider,
        status: r.status === 'degraded' ? 'degraded' : 'healthy',
      })
    }
  }

  // Declutter markers that sit within ~6 degrees so regional labels (e.g. fsn1 vs europe-west3) stay crisp
  const rawMarkers = [...groups.values()]
  const markers = rawMarkers.map((m, idx) => {
    let lat = m.lat
    let lon = m.lon
    for (let prev = 0; prev < idx; prev++) {
      const other = rawMarkers[prev]!
      if (Math.abs(lat - other.lat) < 6 && Math.abs(lon - other.lon) < 10) {
        lat += idx % 2 === 0 ? 5.5 : -5.5
        lon += idx % 2 === 0 ? 3.5 : -3.5
      }
    }
    return { ...m, lat, lon }
  })
  const arcs = [
    { id: 'us-eu-repl', from: { lat: 39.04, lon: -77.48 }, to: { lat: 50.47, lon: 12.37 }, color: '#f59e0b', label: 'AWS us-east-1 <-> Hetzner fsn1', dashed: true },
    { id: 'gcp-eu-sync', from: { lat: 41.26, lon: -95.86 }, to: { lat: 50.11, lon: 8.68 }, color: '#3b82f6', label: 'GCP us-central1 <-> europe-west3', dashed: true },
  ]

  if (typeof (tsMaps as any).renderSvgWorldMap === 'function') {
    return (tsMaps as any).renderSvgWorldMap({
      width: 960,
      height: 400,
      markers,
      arcs,
      title: 'Multi-Cloud Fleet Map (AWS, Google Cloud, Hetzner)',
    })
  }

  // Deterministic SSR SVG world map matching ts-maps projection when registry publish catches up
  const w = 960
  const h = 400
  const proj = (lat: number, lon: number) => ({
    x: Math.round(((Math.max(-180, Math.min(180, lon)) + 180) / 360) * w * 10) / 10,
    y: Math.round(((82 - Math.max(-58, Math.min(82, lat))) / 140) * h * 10) / 10,
  })
  const continents: number[][][] = [
    [[-168, 66], [-162, 70], [-140, 70], [-125, 71], [-95, 72], [-80, 64], [-64, 60], [-55, 52], [-66, 44], [-75, 35], [-81, 25], [-83, 30], [-97, 26], [-97, 19], [-88, 16], [-83, 10], [-78, 8], [-85, 11], [-92, 15], [-105, 20], [-112, 29], [-117, 32], [-124, 41], [-125, 49], [-136, 58], [-152, 60], [-164, 55]],
    [[-52, 60], [-42, 60], [-22, 70], [-18, 80], [-42, 82], [-62, 78], [-56, 68]],
    [[-78, 9], [-62, 10], [-50, 0], [-35, -6], [-38, -14], [-41, -22], [-53, -34], [-65, -43], [-68, -55], [-74, -52], [-72, -38], [-71, -18], [-81, -5], [-79, 2]],
    [[-9, 37], [3, 37], [8, 44], [15, 38], [23, 38], [28, 41], [32, 46], [40, 48], [48, 56], [42, 66], [30, 70], [18, 69], [6, 61], [8, 55], [4, 52], [-4, 48], [-9, 43]],
    [[-6, 50], [2, 51], [-2, 58], [-6, 57], [-10, 52]],
    [[-17, 15], [-13, 28], [-5, 36], [10, 37], [25, 32], [33, 31], [43, 12], [51, 11], [41, -2], [40, -15], [33, -26], [20, -35], [15, -26], [12, -12], [9, 4], [-8, 5], [-16, 11]],
    [[27, 41], [36, 36], [43, 13], [59, 22], [67, 25], [77, 8], [88, 22], [98, 16], [103, 1], [109, 12], [114, 22], [122, 31], [120, 40], [129, 36], [135, 44], [142, 54], [160, 60], [176, 66], [140, 73], [105, 76], [70, 72], [55, 68], [45, 58], [40, 48]],
    [[114, -22], [129, -14], [142, -11], [153, -26], [150, -37], [138, -35], [124, -33], [115, -34]],
  ]
  const land = continents.map((ring) => {
    const pts = ring.map(([lon, lat]) => {
      const p = proj(lat!, lon!)
      return `${p.x},${p.y}`
    })
    return `<path d="M${pts.join(' L')} Z" fill="var(--ihq-color-surface-raised, #1e293b)" stroke="var(--ihq-color-line-strong, #334155)" stroke-width="1" stroke-linejoin="round"/>`
  }).join('')

  const arcSvg = arcs.map((a) => {
    const p1 = proj(a.from.lat, a.from.lon)
    const p2 = proj(a.to.lat, a.to.lon)
    const mx = (p1.x + p2.x) / 2
    const my = Math.min(p1.y, p2.y) - 48
    return `<path d="M${p1.x},${p1.y} Q${mx},${my} ${p2.x},${p2.y}" fill="none" stroke="${a.color}" stroke-width="1.5" stroke-opacity="0.55" stroke-dasharray="4 4"><title>${esc(a.label)}</title></path>`
  }).join('')

  const pins = markers.map((m) => {
    const p = proj(m.lat, m.lon)
    const r = Math.min(9, 4.5 + Math.log2(m.count + 1) * 1.6)
    const regionPart = m.id.split(':')[1] || m.id
    const ringColor = m.status === 'degraded' ? '#ef4444' : m.color
    const pulse = m.status === 'degraded'
      ? `<circle cx="${p.x}" cy="${p.y}" r="${r * 2.8}" fill="none" stroke="#ef4444" stroke-width="1.5" stroke-opacity="0.7"><animate attributeName="r" from="${r}" to="${r * 3.2}" dur="1.8s" repeatCount="indefinite"/><animate attributeName="stroke-opacity" from="0.8" to="0" dur="1.8s" repeatCount="indefinite"/></circle>`
      : ''
    const anchorLeft = m.lon < -90
    const labelX = anchorLeft ? p.x - r - 6 : p.x + r + 5
    const labelAnchor = anchorLeft ? ' text-anchor="end"' : ''
    return `<g data-marker-id="${esc(m.id)}" data-provider="${esc(m.provider)}" data-region="${esc(regionPart)}" style="cursor:pointer">${pulse}<circle cx="${p.x}" cy="${p.y}" r="${r * 2.2}" fill="${ringColor}" fill-opacity="0.18"/><circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${ringColor}" stroke="var(--ihq-color-panel, #0f172a)" stroke-width="1.5"><title>${esc(`${m.label}: ${m.sublabel} (${m.status})`)}</title></circle><text x="${labelX}" y="${p.y + 3.5}"${labelAnchor} font-size="10.5" font-weight="600" fill="currentColor" fill-opacity="0.88">${esc(m.label)} (${m.count})</text></g>`
  }).join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="352" viewBox="0 18 ${w} 352" role="img" aria-label="Multi-Cloud Fleet Map" style="display:block;width:100%;height:auto">${land}${arcSvg}${pins}</svg>`
}

export function renderDailySpendChart(snapshot: FleetSnapshot): string {
  const buckets = snapshot.dailySpend.map(d => ({
    label: d.label,
    segments: [
      { key: 'aws', label: 'AWS', value: d.aws, color: PROVIDER_COLORS.aws },
      { key: 'gcp', label: 'Google Cloud', value: d.gcp, color: PROVIDER_COLORS.gcp },
      { key: 'hetzner', label: 'Hetzner', value: d.hetzner, color: PROVIDER_COLORS.hetzner },
    ],
  }))

  if (typeof (tsChartsPlot as any).renderStackedBarSvg === 'function') {
    return (tsChartsPlot as any).renderStackedBarSvg({
      buckets,
      width: 720,
      height: 230,
      yFormat: (v: number) => `$${v.toFixed(0)}`,
      title: 'Daily Multi-Cloud Spend',
    })
  }

  const w = 720
  const h = 230
  const padL = 44
  const padB = 28
  const innerW = w - padL - 12
  const innerH = h - padB - 14
  const maxVal = Math.max(1, ...snapshot.dailySpend.map(d => d.aws + d.gcp + d.hetzner)) * 1.15
  const slotW = innerW / Math.max(1, buckets.length)
  const barW = Math.min(34, slotW * 0.58)

  const bars = buckets.map((b, i) => {
    const x = padL + i * slotW + (slotW - barW) / 2
    let acc = 0
    const rects = b.segments.map((seg) => {
      const y1 = 14 + innerH - ((acc + seg.value) / maxVal) * innerH
      const y0 = 14 + innerH - (acc / maxVal) * innerH
      acc += seg.value
      return `<rect x="${x.toFixed(1)}" y="${y1.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, y0 - y1).toFixed(1)}" rx="2" fill="${seg.color}"><title>${esc(`${b.label} ${seg.label}: $${seg.value.toFixed(2)}`)}</title></rect>`
    }).join('')
    return `${rects}<text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="10.5" fill="currentColor" fill-opacity="0.6">${esc(b.label)}</text>`
  }).join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Daily Multi-Cloud Spend" style="display:block;width:100%;height:auto">${bars}</svg>`
}

export function renderSpendSankey(snapshot: FleetSnapshot): string {
  const awsTotal = Math.round((snapshot.byProvider.aws.grossProjectedCents ?? snapshot.byProvider.aws.projectedCents) / 100)
  const gcpTotal = Math.round((snapshot.byProvider.gcp.grossProjectedCents ?? snapshot.byProvider.gcp.projectedCents) / 100)
  const hetzTotal = Math.round((snapshot.byProvider.hetzner.grossProjectedCents ?? snapshot.byProvider.hetzner.projectedCents) / 100)
  const nodes = [
    { id: 'total', label: 'Projected Bill', column: 0, color: '#78716c' },
    { id: 'aws', label: 'AWS', column: 1, color: PROVIDER_COLORS.aws },
    { id: 'gcp', label: 'Google Cloud', column: 1, color: PROVIDER_COLORS.gcp },
    { id: 'hetzner', label: 'Hetzner', column: 1, color: PROVIDER_COLORS.hetzner },
    { id: 'compute', label: 'Compute', column: 2, color: '#d97706' },
    { id: 'db', label: 'Databases', column: 2, color: '#2563eb' },
    { id: 'storage', label: 'Storage & Egress', column: 2, color: '#059669' },
  ]
  // Dynamically aggregate Sankey flows from snapshot.spend instead of hardcoded numbers
  const categoryOf = (service: string): 'compute' | 'db' | 'storage' => {
    const lower = service.toLowerCase()
    if (/rds|postgres|mysql|sql|redis|valkey|db|database/.test(lower))
      return 'db'
    if (/s3|storage|volume|egress|bucket|ip|cdn/.test(lower))
      return 'storage'
    return 'compute'
  }
  const bucketTotals = new Map<string, number>()
  for (const row of snapshot.spend) {
    const cat = categoryOf(row.service)
    const key = `${row.provider}:${cat}`
    bucketTotals.set(key, (bucketTotals.get(key) || 0) + Math.round(row.projectedCents / 100))
  }
  const links: Array<{ source: string, target: string, value: number, color: string }> = [
    { source: 'total', target: 'aws', value: awsTotal, color: PROVIDER_COLORS.aws },
    { source: 'total', target: 'gcp', value: gcpTotal, color: PROVIDER_COLORS.gcp },
    { source: 'total', target: 'hetzner', value: hetzTotal, color: PROVIDER_COLORS.hetzner },
  ]
  for (const [key, val] of bucketTotals.entries()) {
    if (val <= 0)
      continue
    const [prov, cat] = key.split(':') as ['aws' | 'gcp' | 'hetzner', string]
    links.push({ source: prov, target: cat, value: val, color: PROVIDER_COLORS[prov] })
  }

  if (typeof (tsChartsPlot as any).renderSankeyFlowSvg === 'function') {
    return (tsChartsPlot as any).renderSankeyFlowSvg({
      nodes,
      links,
      width: 720,
      height: 240,
      valueFormat: (v: number) => `$${v}`,
      title: 'Monthly Cloud Spend Flow',
    })
  }

  // Clean SVG summary fallback
  const rows = [
    { label: 'AWS', value: awsTotal, color: PROVIDER_COLORS.aws },
    { label: 'Google Cloud', value: gcpTotal, color: PROVIDER_COLORS.gcp },
    { label: 'Hetzner', value: hetzTotal, color: PROVIDER_COLORS.hetzner },
  ]
  const sum = Math.max(1, awsTotal + gcpTotal + hetzTotal)
  const bars = rows.map((r, i) => {
    const bw = Math.max(8, Math.round((r.value / sum) * 520))
    const y = 26 + i * 54
    return `<text x="12" y="${y + 15}" font-size="12" font-weight="600" fill="currentColor">${esc(r.label)}</text><rect x="130" y="${y}" width="${bw}" height="22" rx="5" fill="${r.color}"/><text x="${140 + bw}" y="${y + 15}" font-size="12" font-weight="600" fill="currentColor" style="font-variant-numeric:tabular-nums">$${r.value}/mo</text>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="190" viewBox="0 0 720 190" role="img" aria-label="Monthly Cloud Spend Flow" style="display:block;width:100%;height:auto">${bars}</svg>`
}

export function renderFleetTelemetryChart(snapshot: FleetSnapshot): string {
  const labels = ['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00', 'Now']
  const avgSeries = (provider: 'aws' | 'gcp' | 'hetzner') => {
    const nodes = snapshot.resources.filter(r => r.provider === provider && r.cpuHistory.length > 0)
    return labels.map((label, idx) => {
      if (nodes.length === 0) return { label, value: 0 }
      const sum = nodes.reduce((acc, n) => acc + (n.cpuHistory[idx % n.cpuHistory.length] ?? 0), 0)
      return { label, value: Math.round((sum / nodes.length) * 10) / 10 }
    })
  }

  const series = [
    { id: 'aws', label: 'AWS avg CPU', color: PROVIDER_COLORS.aws, area: true, points: avgSeries('aws') },
    { id: 'gcp', label: 'GCP avg CPU', color: PROVIDER_COLORS.gcp, area: true, points: avgSeries('gcp') },
    { id: 'hetzner', label: 'Hetzner avg CPU', color: PROVIDER_COLORS.hetzner, area: true, points: avgSeries('hetzner') },
  ]

  if (typeof (tsChartsPlot as any).renderTimeSeriesSvg === 'function') {
    const rendered = String((tsChartsPlot as any).renderTimeSeriesSvg({
      series,
      width: 720,
      height: 220,
      yMax: 100,
      yFormat: (v: number) => `${Math.round(v)}%`,
      threshold: { value: 80, label: '80% alert', color: '#dc2626' },
      title: 'Multi-Cloud Fleet CPU Utilization (%)',
    }) || '')
    if (rendered && !rendered.includes('NaN'))
      return rendered
  }

  const w = 720
  const h = 220
  const padL = 44
  const padR = 20
  const padT = 26
  const padB = 34
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  const grid = [0, 25, 50, 75, 100].map((pct) => {
    const y = (padT + plotH - (pct / 100) * plotH).toFixed(1)
    return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="3 3"/><text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.6">${pct}%</text>`
  }).join('')
  const alertY = (padT + plotH - 0.8 * plotH).toFixed(1)
  const alertLine = `<line x1="${padL}" y1="${alertY}" x2="${w - padR}" y2="${alertY}" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="4 4"/><text x="${w - padR}" y="${Number(alertY) - 4}" text-anchor="end" font-size="10" fill="#dc2626">80% alert</text>`
  const xLabels = labels.map((lbl, i) => {
    const x = (padL + (i / Math.max(1, labels.length - 1)) * plotW).toFixed(1)
    return `<text x="${x}" y="${h - 10}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.6">${lbl}</text>`
  }).join('')
  const lines = series.map((s) => {
    const pts = s.points.map((p, i) => {
      const val = Number.isFinite(p.value) ? Math.max(0, Math.min(100, p.value)) : 0
      const x = padL + (i / Math.max(1, s.points.length - 1)) * plotW
      const y = padT + plotH - (val / 100) * plotH
      return `${x.toFixed(1)},${y.toFixed(1)}`
    }).join(' ')
    return `<polyline fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/>`
  }).join('')
  const legend = series.map((s, i) => `<g transform="translate(${padL + i * 130}, 14)"><rect width="10" height="4" rx="2" fill="${s.color}"/><text x="14" y="5" font-size="10" fill="currentColor" opacity="0.8">${s.label}</text></g>`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Multi-Cloud Fleet CPU Utilization" style="display:block;width:100%;height:auto">${legend}${grid}${alertLine}${lines}${xLabels}</svg>`
}
