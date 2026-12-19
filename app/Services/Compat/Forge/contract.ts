/**
 * The Forge API contract, as data.
 *
 * `contract.json` is generated from Laravel Forge's published OpenAPI document
 * by `scripts/forge-contract.ts`. Everything the compatibility layer needs to
 * know about the shape of the API comes from here: which operations exist,
 * what each one answers with, which fields a resource carries and what a
 * request must contain. Handlers supply behaviour; the contract supplies form,
 * so the two cannot drift apart without a test noticing.
 */
import contractJson from './contract.json'

export interface ForgeField {
  /** JSON types accepted: s(tring) i(nteger) n(umber) b(oolean) a(rray) o(bject). */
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
  items?: ForgeField
  props?: Record<string, ForgeField>
  required?: string[]
  default?: unknown
}

export type ForgeResponseKind = 'page' | 'list' | 'one' | 'none' | 'raw'

export interface ForgeOperation {
  /** HTTP method. */
  m: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Path template, relative to the API root. */
  p: string
  /** Operation id. */
  id: string
  /** Success status. */
  ok: number
  /** What a success carries. */
  k: ForgeResponseKind
  /** Resource shape name, for `page`, `list` and `one`. */
  r?: string
  /** Request shape name. */
  q?: string
  /** Request content type, when it is not JSON. */
  qt?: string
  /** Response content type, for `raw`. */
  ct?: string
  /** Response shape, for `raw`. */
  shape?: ForgeField
  /** Documented error statuses. */
  err?: number[]
  /** Attributes a list can be filtered on. */
  f?: string[]
  /** Attributes a list can be sorted on. */
  s?: string[]
  /** Relationships that can be included. */
  i?: string[]
}

export interface ForgeResourceShape {
  /** JSON:API type. */
  type: string
  attrs: Record<string, ForgeField>
  required: string[]
  /** Relationship names. */
  rels: string[]
  /** Whether the resource carries a `self` link. */
  links: boolean
}

interface ForgeContract {
  source: string
  openapi: string
  operations: ForgeOperation[]
  resources: Record<string, ForgeResourceShape>
  requests: Record<string, ForgeField>
}

export const forgeContract = contractJson as unknown as ForgeContract

export const forgeOperations: readonly ForgeOperation[] = forgeContract.operations

const operationsById = new Map<string, ForgeOperation>()
for (const operation of forgeOperations)
  operationsById.set(operation.id, operation)

export function forgeOperation(id: string): ForgeOperation {
  const operation = operationsById.get(id)
  if (!operation)
    throw new Error(`Unknown Forge operation: ${id}`)
  return operation
}

export function forgeResource(name: string): ForgeResourceShape {
  const shape = forgeContract.resources[name]
  if (!shape)
    throw new Error(`Unknown Forge resource: ${name}`)
  return shape
}

export function forgeRequest(name: string): ForgeField {
  const shape = forgeContract.requests[name]
  if (!shape)
    throw new Error(`Unknown Forge request: ${name}`)
  return shape
}
