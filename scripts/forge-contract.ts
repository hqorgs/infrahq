#!/usr/bin/env bun
/**
 * Forge API contract generator.
 *
 * Reads Laravel Forge's published OpenAPI document and writes the compact
 * contract InfraHQ's Forge-compatible API is built and tested against:
 * `app/Services/Compat/Forge/contract.json`.
 *
 * Only the interface is kept (paths, verbs, status codes, field names, types,
 * enums and validation bounds). Descriptions and examples are dropped, so the
 * file stays small enough to load at boot and carries no prose.
 *
 *   bun scripts/forge-contract.ts                 # fetch the live document
 *   bun scripts/forge-contract.ts ./docs.openapi  # or read a local copy
 */
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SOURCE = process.argv[2] || 'https://forge.laravel.com/api/docs.openapi'
const OUT = join(resolve(import.meta.dir, '..'), 'app/Services/Compat/Forge/contract.json')
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

type Json = Record<string, any>

export interface ContractField {
  /** JSON types this field accepts: s(tring) i(nteger) n(umber) b(oolean) a(rray) o(bject). */
  t: string
  /** Accepts null. */
  z?: 1
  /** Allowed values. */
  e?: Array<string | number>
  min?: number
  max?: number
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  pattern?: string
  format?: string
  /** Element shape for arrays. */
  items?: ContractField
  /** Nested shape for objects. */
  props?: Record<string, ContractField>
  required?: string[]
  default?: unknown
}

const raw = SOURCE.startsWith('http') ? await (await fetch(SOURCE)).text() : await Bun.file(SOURCE).text()
const spec = JSON.parse(raw) as Json
const schemas = spec.components?.schemas as Record<string, Json>

function deref(node: Json | undefined): Json {
  let current = node || {}
  while (current.$ref)
    current = { ...schemas[String(current.$ref).split('/').pop()!], ...omit(current, '$ref') }
  return current
}

function omit(obj: Json, key: string): Json {
  const { [key]: _dropped, ...rest } = obj
  return rest
}

/** Flatten allOf/anyOf/oneOf into a single object schema. */
function flatten(node: Json | undefined): Json {
  const base = deref(node)
  const parts = [...(base.allOf || []), ...(base.anyOf || []), ...(base.oneOf || [])].map(flatten)
  if (parts.length === 0)
    return base
  const merged: Json = { ...omit(omit(omit(base, 'allOf'), 'anyOf'), 'oneOf') }
  const types = new Set<string>(([] as string[]).concat(merged.type || []))
  const enums = new Set<string | number>(merged.enum || [])
  let allEnumerated = !!merged.enum || !merged.type
  for (const part of parts) {
    for (const t of ([] as string[]).concat(part.type || []))
      types.add(t)
    if (part.enum)
      part.enum.forEach((v: string | number) => enums.add(v))
    else if (part.type !== 'null' && part.type)
      allEnumerated = false
    if (part.properties)
      merged.properties = { ...(merged.properties || {}), ...part.properties }
    if (base.allOf && part.required)
      merged.required = [...new Set([...(merged.required || []), ...part.required])]
    for (const key of ['items', 'pattern', 'format', 'minLength', 'maxLength', 'minimum', 'maximum', 'default']) {
      if (merged[key] === undefined && part[key] !== undefined)
        merged[key] = part[key]
    }
  }
  if (types.size)
    merged.type = [...types]
  if (enums.size && allEnumerated)
    merged.enum = [...enums]
  else delete merged.enum
  return merged
}

const TYPE_CODES: Record<string, string> = { string: 's', integer: 'i', number: 'n', boolean: 'b', array: 'a', object: 'o' }

function field(node: Json | undefined, depth = 0): ContractField {
  const s = flatten(node)
  const types = ([] as string[]).concat(s.type || (s.properties ? 'object' : s.enum ? 'string' : []))
  const out: ContractField = { t: types.filter(t => t !== 'null').map(t => TYPE_CODES[t] || '').join('') }
  if (types.includes('null'))
    out.z = 1
  if (s.enum)
    out.e = s.enum.filter((v: unknown) => v !== null)
  if (s.minimum !== undefined)
    out.min = s.minimum
  if (s.maximum !== undefined)
    out.max = s.maximum
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems', 'pattern', 'format'] as const) {
    if (s[key] !== undefined)
      (out as Json)[key] = s[key]
  }
  if (s.default !== undefined)
    out.default = s.default
  if (s.items && depth < 4)
    out.items = field(s.items, depth + 1)
  if (s.properties && depth < 4) {
    out.props = {}
    for (const [name, prop] of Object.entries<Json>(s.properties))
      out.props[name] = field(prop, depth + 1)
    if (s.required?.length)
      out.required = s.required
  }
  return out
}

/**
 * A few resources are documented without a fixed JSON:API `type`. They still
 * need one in a response, so they take the name Forge's own naming gives them.
 */
const UNTYPED: Record<string, string> = {
  VpcResource: 'vpcs',
  DomainRecordConfigurationResource: 'domainRecordConfigurations',
  ComposerCredentialResource: 'composerCredentials',
  NpmCredentialResource: 'npmCredentials',
}

/**
 * Attributes the document types differently from what the API sends. The
 * integration `enabled` flags are documented as strings but are booleans on
 * the wire, which is also what Forge's own SDK tests feed it.
 */
const RETYPED: Record<string, Record<string, ContractField>> = {
  HorizonIntegrationResource: { enabled: { t: 'b' } },
  OctaneIntegrationResource: { enabled: { t: 'b' } },
  ReverbIntegrationResource: { enabled: { t: 'b' } },
  InertiaIntegrationResource: { enabled: { t: 'b' } },
  PulseIntegrationResource: { enabled: { t: 'b' } },
  // Null while no deployment is under way: the Forge CLI refuses to deploy a site whose status is anything else.
  SiteResource: { deployment_status: { t: 's', z: 1 } },
}

const resources: Record<string, Json> = {}
const requests: Record<string, ContractField> = {}

function resource(name: string): string {
  if (resources[name])
    return name
  const s = flatten(schemas[name])
  const attrs = flatten(s.properties?.attributes)
  const fields: Record<string, ContractField> = {}
  for (const [attr, prop] of Object.entries<Json>(attrs.properties || {}))
    fields[attr] = RETYPED[name]?.[attr] ?? field(prop)
  resources[name] = {
    type: s.properties?.type?.enum?.[0] ?? UNTYPED[name] ?? null,
    attrs: fields,
    required: attrs.required || [],
    rels: Object.keys(s.properties?.relationships?.properties || {}),
    links: !!s.properties?.links,
  }
  return name
}

function refName(node: Json | undefined): string | null {
  return node?.$ref ? String(node.$ref).split('/').pop()! : null
}

const ops: Json[] = []
for (const [path, item] of Object.entries<Json>(spec.paths)) {
  for (const method of METHODS) {
    const op = item[method]
    if (!op)
      continue
    const success = Object.keys(op.responses).map(Number).filter(code => code >= 200 && code < 300).sort()[0] ?? 200
    const response = op.responses[String(success)] || {}
    const contentType = Object.keys(response.content || {})[0] || null
    const body = contentType ? response.content[contentType].schema : null
    const data = body?.properties?.data
    const entry: Json = { m: method.toUpperCase(), p: path, id: op.operationId, ok: success }

    if (!body) {
      entry.k = 'none'
    }
    else if (data?.type === 'array') {
      entry.k = body.properties?.meta ? 'page' : 'list'
      const name = refName(data.items)
      if (name)
        entry.r = resource(name)
    }
    else if (refName(data)) {
      entry.k = 'one'
      entry.r = resource(refName(data)!)
    }
    else if (refName(body) && schemas[refName(body)!]?.properties?.attributes) {
      entry.k = 'one'
      entry.r = resource(refName(body)!)
    }
    else {
      entry.k = 'raw'
      entry.ct = contentType
      entry.shape = field(body)
    }

    const requestContent = op.requestBody?.content
    if (requestContent) {
      const requestType = Object.keys(requestContent)[0]!
      const schema = requestContent[requestType].schema
      const name = refName(schema) || `${op.operationId}.request`
      requests[name] ||= field(schema)
      entry.q = name
      if (requestType !== 'application/json')
        entry.qt = requestType
    }

    const errors = Object.keys(op.responses).map(Number).filter(code => code >= 400)
    if (errors.length)
      entry.err = errors

    const params: Json[] = [...(item.parameters || []), ...(op.parameters || [])]
    const filters = params.filter(p => p.in === 'query' && /^filter\[/.test(p.name)).map(p => p.name.slice(7, -1))
    const sorts = params.find(p => p.in === 'query' && p.name === 'sort')?.schema?.items?.enum
    const includes = params.find(p => p.in === 'query' && p.name === 'include')?.schema?.items?.enum
    if (filters.length)
      entry.f = filters
    if (sorts)
      entry.s = sorts.filter((v: string) => !v.startsWith('-'))
    if (includes)
      entry.i = includes
    ops.push(entry)
  }
}

const contract = {
  source: 'https://forge.laravel.com/api/docs.openapi',
  openapi: spec.openapi,
  operations: ops,
  resources,
  requests,
}
writeFileSync(OUT, `${JSON.stringify(contract)}\n`)
console.log(`forge contract: ${ops.length} operations, ${Object.keys(resources).length} resources, ${Object.keys(requests).length} request shapes -> ${OUT}`)
