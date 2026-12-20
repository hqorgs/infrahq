/**
 * The core of the Forge-compatible client: requests, errors, pagination and
 * resources. It follows Laravel's Forge SDK (laravel/forge-sdk, MIT) method
 * for method, so code written against that SDK reads the same here. The
 * several hundred endpoint methods are generated into methods.ts.
 */

/** A `fetch`, or anything that answers like one. */
export type ForgeFetch = (url: string, init: { method: string, headers: Record<string, string>, body?: string, redirect?: 'manual' }) => Promise<Response>

export interface ForgeOptions {
  /** Where the API lives. Ends up with one trailing slash. */
  baseUrl?: string
  fetch?: ForgeFetch
}

export const DEFAULT_BASE_URL = 'https://infrahq.org/api/forge/'

/**
 * The HTTP status and body of a failed request, on every error the SDK
 * throws for one, so a caller can tell a 401 from a 502 without parsing a
 * message.
 */
export interface ResponseError extends Error {
  status?: number
  body?: string
}

function withResponse<T extends Error>(error: T, response: Response, body: string): T & ResponseError {
  return Object.assign(error, { status: response.status, body })
}

export class ValidationException extends Error {
  constructor(public errorBag: any) {
    super('The given data failed to pass validation.')
  }

  /** The decoded response body, as the Forge SDK hands it over. */
  errors(): any {
    return this.errorBag
  }
}

export class ForbiddenException extends Error {}

export class NotFoundException extends Error {}

export class FailedActionException extends Error {}

export class RateLimitExceededException extends Error {
  /** Unix time at which the limit lifts, when the server said. */
  constructor(public rateLimitResetsAt: number | null) {
    super('Too Many Requests.')
  }
}

export class TimeoutException extends Error {
  constructor(private readonly lastOutput: any[]) {
    super('Script timed out while waiting for the process to complete.')
  }

  output(): any[] {
    return this.lastOutput
  }
}

/** Keys the server and site methods take for logs. */
export const LogKey = {
  NginxAccess: 'nginx-access',
  NginxError: 'nginx-error',
  Redis: 'redis-server',
  Meilisearch: 'meilisearch',
  UnattendedUpgrades: 'unattended-upgrades',
  Ssh: 'ssh',
  Php5: 'php-5',
  Php56: 'php-5.6',
  Php70: 'php-7.0',
  Php71: 'php-7.1',
  Php72: 'php-7.2',
  Php73: 'php-7.3',
  Php74: 'php-7.4',
  Php80: 'php-8.0',
  Php81: 'php-8.1',
  Php82: 'php-8.2',
  Php83: 'php-8.3',
  Php84: 'php-8.4',
  Php85: 'php-8.5',
  Mysql: 'database-mysql',
  MariaDb: 'database-mariadb',
  Postgresql: 'database-postgresql',
} as const

const isMap = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `http_build_query`: nested values become `page[size]=5`, booleans 1 and 0, nulls nothing. */
export function buildQuery(query: Record<string, any>): string {
  const pairs: string[] = []
  const add = (name: string, value: any): void => {
    if (value === null || value === undefined)
      return
    if (typeof value === 'object') {
      for (const [key, inner] of Object.entries(value))
        add(`${name}[${key}]`, inner)
      return
    }
    pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(value === true ? '1' : value === false ? '0' : String(value))}`)
  }
  for (const [name, value] of Object.entries(query ?? {}))
    add(name, value)
  return pairs.join('&')
}

const isEmpty = (value: any): boolean => value === null || value === undefined || (typeof value === 'object' && Object.keys(value).length === 0)

const camelCase = (name: string): string => name.replace(/_+([^_]|$)/g, (_, next: string) => next.toUpperCase())

type Props = Record<string, [string, unknown?]>

const propsCache = new WeakMap<object, Props>()

/** A resource class's declared properties, with those it inherits. */
function propsOf(cls: any): Props {
  let props = propsCache.get(cls)
  if (!props) {
    props = cls === Resource ? Resource.props : { ...propsOf(Object.getPrototypeOf(cls)), ...(Object.hasOwn(cls, 'props') ? cls.props : {}) }
    propsCache.set(cls, props!)
  }
  return props!
}

function coerce(type: string, value: unknown): unknown {
  if (typeof value === 'object')
    return value
  switch (type) {
    case 'int': return Math.trunc(Number(value)) || 0
    case 'float': return Number(value) || 0
    case 'string': return typeof value === 'boolean' ? (value ? '1' : '') : String(value)
    case 'bool': return !(!value || value === '0')
    default: return value
  }
}

/**
 * One thing the API returned. A JSON:API object is flattened, so
 * `server.name` reads `data.attributes.name`; names turn to camelCase and
 * values take the type the property is declared with (ids become numbers).
 * Only declared properties are set on the object. Everything that came back,
 * declared or not, stays in `attributes`.
 */
export class Resource {
  static props: Props = { attributes: ['array'], relationships: ['array'], links: ['array'] }

  attributes: Record<string, any>
  relationships: Record<string, any> = {}
  links: Record<string, any> = {}
  /** The response's `included` list. Read it through included(). */
  // Declared only: set in the constructor as properties JSON never sees.
  protected declare includedResources: any[]
  protected declare forge: any;
  [property: string]: any

  constructor(attributes: Record<string, any> = {}, forge: any = null, included: any[] = []) {
    this.attributes = isMap(attributes) ? attributes : {}
    // Not enumerable: the client holds the API token, and a resource handed
    // to JSON.stringify, console.log or a response must not carry it along.
    Object.defineProperty(this, 'forge', { value: forge, writable: true, enumerable: false, configurable: true })
    Object.defineProperty(this, 'includedResources', { value: included, writable: true, enumerable: false, configurable: true })
    const props = propsOf(this.constructor)
    for (const name in props) {
      const [type, fallback] = props[name]!
      if (fallback !== undefined)
        this[name] = Array.isArray(fallback) ? [...fallback] : fallback
      else if (type[0] === '?')
        this[name] = null
    }
    this.fill(props)
  }

  /** The included resources a relationship points at. */
  included(name: string): any[] {
    const data = this.relationships?.[name]?.data
    if (!data || typeof data !== 'object')
      return []
    const pointers: any[] = Array.isArray(data) ? data : [data]
    const index = new Map<string, any>()
    for (const item of this.includedResources) {
      if (item?.type !== undefined && item?.id !== undefined)
        index.set(`${item.type}:${item.id}`, item)
    }
    return pointers.map(pointer => index.get(`${pointer?.type}:${pointer?.id}`)).filter(match => match !== undefined)
  }

  protected fill(props: Props): void {
    const nested = this.attributes.attributes
    if (isMap(nested)) {
      const { attributes: _nested, ...envelope } = this.attributes
      this.attributes = { ...envelope, ...nested }
      // The envelope's `type` goes, unless the attributes carry one of their own (a monitor's "disk").
      if (!('type' in nested))
        delete this.attributes.type
    }
    for (const name in this.attributes) {
      const property = camelCase(name)
      const spec = props[property]
      if (!spec)
        continue
      const value = this.attributes[name]
      const nullable = spec[0][0] === '?' || spec[0] === 'mixed'
      if (value === null || value === undefined) {
        if (nullable)
          this[property] = null
        continue
      }
      this[property] = coerce(nullable && spec[0] !== 'mixed' ? spec[0].slice(1) : spec[0], value)
    }
  }

  protected transformCollection<T extends Resource>(collection: any[], cls: ResourceClass<T>, extraData: Record<string, any> = {}): T[] {
    return (collection ?? []).map(data => new cls({ ...extraData, ...data }, this.forge))
  }
}

export type ResourceClass<T extends Resource = Resource> = new (attributes?: Record<string, any>, forge?: any, included?: any[]) => T

/** One page of a collection, and the way to the next. */
export class CursorPaginator<T = any> implements Iterable<T> {
  constructor(
    protected pageItems: T[] = [],
    protected cursor: string | null = null,
    protected size: number | null = null,
    protected forge: ForgeHttp | null = null,
    protected uri = '',
    protected cls: ResourceClass<any> = Resource,
    protected organizationSlug: string | null = null,
    protected serverId: number | null = null,
    protected siteId: number | null = null,
    protected extra: Record<string, any> = {},
    protected query: Record<string, any> = {},
  ) {}

  items(): T[] {
    return this.pageItems
  }

  toArray(): T[] {
    return this.pageItems
  }

  jsonSerialize(): T[] {
    return this.pageItems
  }

  toJSON(): T[] {
    return this.pageItems
  }

  nextCursor(): string | null {
    return this.cursor
  }

  hasMorePages(): boolean {
    return this.cursor !== null
  }

  perPage(): number | null {
    return this.size
  }

  async nextPage(): Promise<CursorPaginator<T> | null> {
    if (this.cursor === null || !this.forge)
      return null
    const query = { ...this.query, page: { ...(this.query.page ?? {}), cursor: this.cursor } }
    return this.forge.paginatedCollection(this.uri, this.cls, this.organizationSlug, this.serverId, this.siteId, this.extra, query, this.query)
  }

  /** Every item of this page and all that follow, fetching as it goes. */
  async* lazy(): AsyncGenerator<T> {
    for await (const page of this.lazyPages())
      yield* page.items()
  }

  async* lazyPages(): AsyncGenerator<CursorPaginator<T>> {
    for (let page: CursorPaginator<T> | null = this; page; page = await page.nextPage())
      yield page
  }

  [Symbol.iterator](): Iterator<T> {
    return this.pageItems[Symbol.iterator]()
  }

  getIterator(): Iterator<T> {
    return this[Symbol.iterator]()
  }

  count(): number {
    return this.pageItems.length
  }

  get length(): number {
    return this.pageItems.length
  }

  offsetExists(offset: number): boolean {
    return this.pageItems[offset] !== undefined && this.pageItems[offset] !== null
  }

  offsetGet(offset: number): T {
    return this.pageItems[offset]!
  }

  offsetSet(offset: number | null, value: T): void {
    if (offset === null)
      this.pageItems.push(value)
    else
      this.pageItems[offset] = value
  }

  offsetUnset(offset: number): void {
    delete this.pageItems[offset]
  }
}

const INSTALLED_KEYS: Record<string, string> = {
  'horizon': 'horizon_installed',
  'octane': 'octane_installed',
  'reverb': 'reverb_installed',
  'inertia': 'inertia_installed',
  'pulse': 'pulse_installed',
  'laravel-maintenance': 'laravel_installed',
  'laravel-scheduler': 'laravel_installed',
}

export class ForgeHttp {
  // A private field: never enumerated, never serialised, never logged.
  #apiKey = ''
  protected fetchImpl: ForgeFetch = (url, init) => fetch(url, init)
  baseUrl = DEFAULT_BASE_URL
  /** Seconds the create-and-wait methods poll for. */
  timeout = 30

  constructor(apiKey: string | null = null, client: ForgeOptions | ForgeFetch | null = null) {
    this.setApiKey(apiKey ?? '', client)
  }

  setApiKey(apiKey: string, client: ForgeOptions | ForgeFetch | null = null): this {
    this.#apiKey = apiKey
    const options = typeof client === 'function' ? { fetch: client } : client
    if (options?.fetch)
      this.fetchImpl = options.fetch
    if (options?.baseUrl)
      this.baseUrl = `${options.baseUrl.replace(/\/+$/, '')}/`
    return this
  }

  setTimeout(timeout: number): this {
    this.timeout = timeout
    return this
  }

  getTimeout(): number {
    return this.timeout
  }

  get(uri: string, query: Record<string, any> = {}): Promise<any> {
    return this.request('GET', uri, {}, query)
  }

  post(uri: string, payload: Record<string, any> = {}): Promise<any> {
    return this.request('POST', uri, payload)
  }

  put(uri: string, payload: Record<string, any> = {}): Promise<any> {
    return this.request('PUT', uri, payload)
  }

  patch(uri: string, payload: Record<string, any> = {}): Promise<any> {
    return this.request('PATCH', uri, payload)
  }

  delete(uri: string, payload: Record<string, any> = {}): Promise<any> {
    return this.request('DELETE', uri, payload)
  }

  /** The decoded body; `null` when there is none, the text when it is not JSON. */
  async request(verb: string, uri: string, payload: Record<string, any> = {}, query: Record<string, any> = {}): Promise<any> {
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${this.#apiKey}`,
      'Accept': 'application/vnd.api+json',
      'Content-Type': 'application/vnd.api+json',
      'User-Agent': 'InfraHQ Forge JS/1.0',
    }
    const search = isEmpty(query) ? '' : buildQuery(query)
    // A redirect is not followed: fetch drops the token on the way to
    // another host and turns a POST into a GET, so the request would fail
    // with a misleading answer. Saying where it was sent is more use.
    const response = await this.fetchImpl(
      `${this.baseUrl}${uri}${search ? `?${search}` : ''}`,
      isEmpty(payload) ? { method: verb, headers, redirect: 'manual' } : { method: verb, headers, body: JSON.stringify(payload), redirect: 'manual' },
    )
    const body = await response.text()
    if (response.status >= 300 && response.status <= 399) {
      const location = response.headers.get('location')
      throw withResponse(new Error(`The API answered with a redirect${location ? ` to ${location}` : ''}. Use that address as the base URL.`), response, body)
    }
    if (response.status < 200 || response.status > 299)
      this.handleRequestError(response, body)
    if (body === '')
      return null
    try {
      return JSON.parse(body) ?? body
    }
    catch {
      return body
    }
  }

  protected handleRequestError(response: Response, body: string): never {
    if (response.status === 422) {
      let errors: any = null
      try {
        errors = JSON.parse(body)
      }
      catch {}
      throw withResponse(new ValidationException(errors), response, body)
    }
    if (response.status === 403)
      throw withResponse(new ForbiddenException(body), response, body)
    if (response.status === 404)
      throw withResponse(new NotFoundException(), response, body)
    if (response.status === 400)
      throw withResponse(new FailedActionException(body), response, body)
    if (response.status === 429) {
      const reset = response.headers.get('x-ratelimit-reset')
      throw withResponse(new RateLimitExceededException(reset === null ? null : Math.trunc(Number(reset))), response, body)
    }
    throw withResponse(new Error(body || `The request failed with status ${response.status}.`), response, body)
  }

  /** Call until it answers with something truthy, or `timeout` seconds pass. */
  async retry<T>(timeout: number, callback: () => T | Promise<T>, sleep = 5): Promise<NonNullable<T>> {
    const start = Date.now()
    for (;;) {
      const output = await callback()
      // PHP's idea of truth, which the SDK's callers rely on: an empty list is not an answer.
      if (output && output !== '0' && !(Array.isArray(output) && output.length === 0))
        return output as NonNullable<T>
      if (Date.now() - start >= timeout * 1000)
        throw new TimeoutException(output === null || output === undefined || output === false ? [] : Array.isArray(output) ? output : [output])
      await new Promise(resolve => setTimeout(resolve, sleep * 1000))
    }
  }

  private context(organizationSlug?: string | null, serverId?: number | null, siteId?: number | null, extra?: Record<string, any>): Record<string, any> {
    const context: Record<string, any> = { ...extra }
    if (organizationSlug !== null && organizationSlug !== undefined)
      context.organization_slug = organizationSlug
    if (serverId !== null && serverId !== undefined)
      context.server_id = serverId
    if (siteId !== null && siteId !== undefined)
      context.site_id = siteId
    return context
  }

  transformCollection<T extends Resource>(collection: any[], cls: ResourceClass<T>, organizationSlug?: string | null, serverId?: number | null, siteId?: number | null, extra: Record<string, any> = {}, included: any[] = []): T[] {
    const context = this.context(organizationSlug, serverId, siteId, extra)
    return (Array.isArray(collection) ? collection : []).map(data => new cls({ ...context, ...data }, this, included))
  }

  newResource<T extends Resource>(cls: ResourceClass<T>, data: Record<string, any>, organizationSlug?: string | null, serverId?: number | null, siteId?: number | null, extra: Record<string, any> = {}, included: any[] = []): T {
    return new cls({ ...this.context(organizationSlug, serverId, siteId, extra), ...(isMap(data) ? data : {}) }, this, included)
  }

  /**
   * `pageQuery` is the query the paginator keeps for its next page: the
   * caller's own, without the cursor this request was made with.
   */
  async paginatedCollection<T extends Resource>(uri: string, cls: ResourceClass<T>, organizationSlug?: string | null, serverId?: number | null, siteId?: number | null, extra: Record<string, any> = {}, query: Record<string, any> = {}, pageQuery: Record<string, any> = query): Promise<CursorPaginator<T>> {
    const response = await this.get(uri, query)
    return new CursorPaginator<T>(
      this.transformCollection(response?.data ?? [], cls, organizationSlug, serverId, siteId, extra, response?.included ?? []),
      response?.meta?.next_cursor ?? null,
      response?.meta?.per_page ?? null,
      this,
      uri,
      cls,
      organizationSlug ?? null,
      serverId ?? null,
      siteId ?? null,
      extra,
      pageQuery,
    )
  }

  /** Give every integration the same `installed` and `type`, whatever its own name for them. */
  normalizeIntegration(data: Record<string, any>, type: string, organizationSlug: string, serverId: number, siteId: number): Record<string, any> {
    const normal: Record<string, any> = isMap(data) ? { ...data } : {}
    const key = INSTALLED_KEYS[type]
    if (isMap(normal.attributes)) {
      normal.attributes = { ...normal.attributes, type }
      if (key && key in normal.attributes) {
        normal.attributes.installed = normal.attributes[key]
        delete normal.attributes[key]
      }
    }
    else if (key && key in normal) {
      normal.installed = normal[key]
      delete normal[key]
    }
    normal.type = type
    return { organization_slug: organizationSlug, server_id: serverId, site_id: siteId, ...normal }
  }
}
