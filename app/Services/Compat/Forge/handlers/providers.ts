/**
 * The provider catalog: which clouds a server can be created on, and the
 * regions and sizes each one offers.
 *
 * Forge keys providers by its own slugs (`ocean2`, `custom`); the catalog
 * keeps those so a script written against Forge finds what it expects.
 */
import type { ForgeCall, ForgeItem } from '../engine'
import { mustExist } from '../engine'
import { on } from '../registry'

interface Size {
  code: string
  name: string
  series: string
  category: string
  cpus: number
  /** MB. */
  ram: number
  /** GB. */
  disk: number
  arch?: 'arm64'
}

interface Provider {
  slug: string
  name: string
  simple: string
  currency: string
  symbol: string
  defaultSize: string | null
  defaultRegion: string | null
  regions: Array<[code: string, name: string]>
  sizes: Size[]
}

function sizes(series: string, category: string, arch: 'arm64' | undefined, rows: Array<[code: string, cpus: number, ramGb: number, disk: number]>): Size[] {
  return rows.map(([code, cpus, ramGb, disk]) => ({
    code,
    name: `${code} (${cpus} vCPU, ${ramGb} GB RAM, ${disk} GB SSD)`,
    series,
    category,
    cpus,
    ram: ramGb * 1024,
    disk,
    arch,
  }))
}

const PROVIDERS: Provider[] = [
  {
    slug: 'hetzner',
    name: 'Hetzner Cloud',
    simple: 'Hetzner',
    currency: 'EUR',
    symbol: '€',
    defaultSize: 'cax21',
    defaultRegion: 'fsn1',
    regions: [['fsn1', 'Falkenstein'], ['nbg1', 'Nuremberg'], ['hel1', 'Helsinki'], ['ash', 'Ashburn, VA'], ['hil', 'Hillsboro, OR'], ['sin', 'Singapore']],
    sizes: [
      ...sizes('CAX', 'Shared vCPU (Arm)', 'arm64', [['cax11', 2, 4, 40], ['cax21', 4, 8, 80], ['cax31', 8, 16, 160], ['cax41', 16, 32, 320]]),
      ...sizes('CPX', 'Shared vCPU (AMD)', undefined, [['cpx11', 2, 2, 40], ['cpx21', 3, 4, 80], ['cpx31', 4, 8, 160], ['cpx41', 8, 16, 240], ['cpx51', 16, 32, 360]]),
      ...sizes('CCX', 'Dedicated vCPU', undefined, [['ccx13', 2, 8, 80], ['ccx23', 4, 16, 160], ['ccx33', 8, 32, 240], ['ccx43', 16, 64, 360]]),
    ],
  },
  {
    slug: 'aws',
    name: 'Amazon Web Services',
    simple: 'AWS',
    currency: 'USD',
    symbol: '$',
    defaultSize: 'm7g.xlarge',
    defaultRegion: 'us-east-1',
    regions: [
      ['us-east-1', 'N. Virginia'],
      ['us-east-2', 'Ohio'],
      ['us-west-2', 'Oregon'],
      ['ca-central-1', 'Canada (Central)'],
      ['eu-west-1', 'Ireland'],
      ['eu-west-2', 'London'],
      ['eu-central-1', 'Frankfurt'],
      ['ap-southeast-1', 'Singapore'],
      ['ap-southeast-2', 'Sydney'],
      ['ap-northeast-1', 'Tokyo'],
      ['sa-east-1', 'Sao Paulo'],
    ],
    sizes: [
      ...sizes('T4g', 'Burstable (Graviton)', 'arm64', [['t4g.small', 2, 2, 20], ['t4g.medium', 2, 4, 20], ['t4g.large', 2, 8, 20]]),
      ...sizes('M7g', 'General purpose (Graviton)', 'arm64', [['m7g.large', 2, 8, 20], ['m7g.xlarge', 4, 16, 20], ['m7g.2xlarge', 8, 32, 20]]),
      ...sizes('T3', 'Burstable', undefined, [['t3.small', 2, 2, 20], ['t3.medium', 2, 4, 20], ['t3.large', 2, 8, 20]]),
      ...sizes('C7g', 'Compute optimized (Graviton)', 'arm64', [['c7g.large', 2, 4, 20], ['c7g.xlarge', 4, 8, 20]]),
      ...sizes('R8g', 'Memory optimized (Graviton)', 'arm64', [['r8g.large', 2, 16, 20], ['r8g.xlarge', 4, 32, 20]]),
    ],
  },
  {
    slug: 'ocean2',
    name: 'DigitalOcean',
    simple: 'DigitalOcean',
    currency: 'USD',
    symbol: '$',
    defaultSize: 's-2vcpu-4gb',
    defaultRegion: 'nyc3',
    regions: [['nyc1', 'New York 1'], ['nyc3', 'New York 3'], ['sfo3', 'San Francisco 3'], ['tor1', 'Toronto 1'], ['ams3', 'Amsterdam 3'], ['fra1', 'Frankfurt 1'], ['lon1', 'London 1'], ['sgp1', 'Singapore 1'], ['blr1', 'Bangalore 1'], ['syd1', 'Sydney 1']],
    sizes: [
      ...sizes('Basic', 'Shared CPU', undefined, [['s-1vcpu-1gb', 1, 1, 25], ['s-1vcpu-2gb', 1, 2, 50], ['s-2vcpu-2gb', 2, 2, 60], ['s-2vcpu-4gb', 2, 4, 80], ['s-4vcpu-8gb', 4, 8, 160], ['s-8vcpu-16gb', 8, 16, 320]]),
      ...sizes('General Purpose', 'Dedicated CPU', undefined, [['g-2vcpu-8gb', 2, 8, 25], ['g-4vcpu-16gb', 4, 16, 50], ['g-8vcpu-32gb', 8, 32, 100]]),
    ],
  },
  {
    slug: 'vultr',
    name: 'Vultr',
    simple: 'Vultr',
    currency: 'USD',
    symbol: '$',
    defaultSize: 'vc2-2c-4gb',
    defaultRegion: 'ewr',
    regions: [['ewr', 'New Jersey'], ['ord', 'Chicago'], ['dfw', 'Dallas'], ['lax', 'Los Angeles'], ['sea', 'Seattle'], ['ams', 'Amsterdam'], ['fra', 'Frankfurt'], ['lhr', 'London'], ['nrt', 'Tokyo'], ['sgp', 'Singapore'], ['syd', 'Sydney']],
    sizes: [
      ...sizes('Cloud Compute', 'Shared CPU', undefined, [['vc2-1c-1gb', 1, 1, 25], ['vc2-1c-2gb', 1, 2, 55], ['vc2-2c-4gb', 2, 4, 80], ['vc2-4c-8gb', 4, 8, 160], ['vc2-6c-16gb', 6, 16, 320]]),
      ...sizes('High Performance', 'Shared CPU (NVMe)', undefined, [['vhp-2c-4gb-amd', 2, 4, 100], ['vhp-4c-8gb-amd', 4, 8, 180]]),
    ],
  },
  {
    slug: 'custom',
    name: 'Custom VPS',
    simple: 'Custom',
    currency: 'USD',
    symbol: '$',
    defaultSize: null,
    defaultRegion: null,
    regions: [],
    sizes: [],
  },
]

const BY_SLUG = new Map(PROVIDERS.map(provider => [provider.slug, provider]))
// Forge accepts both of its DigitalOcean and Vultr slugs.
BY_SLUG.set('vultr2', BY_SLUG.get('vultr')!)

/** Whether a provider offers a region and size, for validating a new server. */
export function catalogHas(slug: string, region?: string, size?: string): { region: boolean, size: boolean } {
  const provider = BY_SLUG.get(slug)
  return {
    region: !region || !provider || provider.regions.length === 0 || provider.regions.some(([code]) => code === region),
    size: !size || !provider || provider.sizes.length === 0 || provider.sizes.some(entry => entry.code === size),
  }
}

export function catalogDefaults(slug: string): { region: string | null, size: string | null, cpus: number, ramGb: number, disk: number } {
  const provider = BY_SLUG.get(slug)
  return { region: provider?.defaultRegion ?? null, size: provider?.defaultSize ?? null, cpus: 2, ramGb: 4, disk: 80 }
}

export function catalogSize(slug: string, code: string): Size | undefined {
  return BY_SLUG.get(slug)?.sizes.find(entry => entry.code === code)
}

function providerOf(call: ForgeCall): Provider {
  return mustExist(BY_SLUG.get(call.params.provider ?? ''))
}

function providerItem(provider: Provider, index: number): ForgeItem {
  return {
    id: index + 1,
    attrs: {
      name: provider.name,
      slug: provider.slug,
      simple_name: provider.simple,
      currency: provider.currency,
      currency_symbol: provider.symbol,
      default_size_code: provider.defaultSize,
      default_region_code: provider.defaultRegion,
    },
    self: `providers/${provider.slug}`,
  }
}

function sizeItem(provider: Provider, size: Size, index: number, region?: string): ForgeItem {
  return {
    id: index + 1,
    attrs: {
      name: size.name,
      code: size.code,
      series: size.series,
      category: size.category,
      cpus: size.cpus,
      disk_type: 'ssd',
      architecture: size.arch ?? 'x86_64',
      ram: size.ram,
      disk: size.disk,
    },
    self: region ? `providers/${provider.slug}/regions/${region}/sizes/${size.code}` : `providers/${provider.slug}/sizes/${size.code}`,
  }
}

function regionItem(provider: Provider, region: [string, string], index: number): ForgeItem {
  return {
    id: index + 1,
    attrs: { name: region[1], code: region[0], alternate_code: null },
    self: `providers/${provider.slug}/regions/${region[0]}`,
  }
}

function regionOf(call: ForgeCall, provider: Provider): [string, string] {
  return mustExist(provider.regions.find(([code]) => code === call.params.providerRegion))
}

function sizeOf(call: ForgeCall, provider: Provider): { size: Size, index: number } {
  const index = provider.sizes.findIndex(entry => entry.code === call.params.providerSize)
  return { size: mustExist(provider.sizes[index]), index }
}

on('GET /providers', () => PROVIDERS.map(providerItem))
on('GET /providers/{provider}', (call) => {
  const provider = providerOf(call)
  return providerItem(provider, PROVIDERS.indexOf(provider))
})
on('GET /providers/{provider}/sizes', (call) => {
  const provider = providerOf(call)
  return provider.sizes.map((size, index) => sizeItem(provider, size, index))
})
on('GET /providers/{provider}/sizes/{providerSize}', (call) => {
  const provider = providerOf(call)
  const { size, index } = sizeOf(call, provider)
  return sizeItem(provider, size, index)
})
on('GET /providers/{provider}/regions', (call) => {
  const provider = providerOf(call)
  return provider.regions.map((region, index) => regionItem(provider, region, index))
})
on('GET /providers/{provider}/regions/{providerRegion}', (call) => {
  const provider = providerOf(call)
  const region = regionOf(call, provider)
  return regionItem(provider, region, provider.regions.indexOf(region))
})
// Every size is offered in every region of its provider.
on('GET /providers/{provider}/regions/{providerRegion}/sizes', (call) => {
  const provider = providerOf(call)
  const region = regionOf(call, provider)
  return provider.sizes.map((size, index) => sizeItem(provider, size, index, region[0]))
})
on('GET /providers/{provider}/regions/{providerRegion}/sizes/{providerSize}', (call) => {
  const provider = providerOf(call)
  const region = regionOf(call, provider)
  const { size, index } = sizeOf(call, provider)
  return sizeItem(provider, size, index, region[0])
})
