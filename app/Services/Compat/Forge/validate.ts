/**
 * Request validation driven by the contract.
 *
 * Each request shape is compiled once into a validator and cached, so a
 * request pays for the checks its own fields need and nothing else. Failures
 * come back keyed by dotted field path with Laravel's wording, because that
 * is what a Forge client's `ValidationException` hands to the caller.
 *
 * A validator also returns the cleaned input: only declared fields survive,
 * and the scalar leniency Laravel allows (a numeric string for an integer, a
 * number where a string is expected, 1/0 for a boolean) is resolved here so
 * handlers always see the declared type.
 */
import type { ForgeField } from './contract'
import { forgeRequest } from './contract'

export type ValidationErrors = Record<string, string[]>

type Check = (value: any, path: string, errors: ValidationErrors) => any

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TRUE_VALUES = new Set<unknown>([true, 1, '1', 'true'])
const FALSE_VALUES = new Set<unknown>([false, 0, '0', 'false'])

function label(path: string): string {
  return path.replace(/_/g, ' ')
}

function fail(errors: ValidationErrors, path: string, message: string): undefined {
  (errors[path] ??= []).push(message)
  return undefined
}

function compileField(field: ForgeField): Check {
  const types = field.t
  const nullable = field.z === 1
  const allowed = field.e ? new Set<unknown>(field.e.flatMap(v => [v, String(v)])) : null
  const pattern = field.pattern ? safeRegExp(field.pattern) : null
  const object = field.props ? compileObject(field) : null
  const element = field.items ? compileField(field.items) : null
  const wantsString = types.includes('s')
  const wantsInteger = types.includes('i')
  const wantsNumber = types.includes('n')
  const wantsBoolean = types.includes('b')
  const wantsArray = types.includes('a')
  const wantsObject = types.includes('o')

  return (value, path, errors) => {
    if (value === null) {
      if (nullable)
        return null
      return fail(errors, path, `The ${label(path)} field is required.`)
    }

    let out = value
    if (wantsArray && Array.isArray(value)) {
      if (field.minItems !== undefined && value.length < field.minItems)
        return fail(errors, path, `The ${label(path)} field must have at least ${field.minItems} items.`)
      if (field.maxItems !== undefined && value.length > field.maxItems)
        return fail(errors, path, `The ${label(path)} field must not have more than ${field.maxItems} items.`)
      out = element ? value.map((item, index) => element(item, `${path}.${index}`, errors)) : value
    }
    else if (wantsObject && typeof value === 'object' && !Array.isArray(value)) {
      out = object ? object(value, path, errors) : value
    }
    else if (wantsBoolean && (TRUE_VALUES.has(value) || FALSE_VALUES.has(value))) {
      out = TRUE_VALUES.has(value)
    }
    else if ((wantsInteger || wantsNumber) && isNumeric(value) && !(wantsString && typeof value === 'string')) {
      out = Number(value)
      if (wantsInteger && !wantsNumber && !Number.isInteger(out))
        return fail(errors, path, `The ${label(path)} field must be an integer.`)
      if (field.min !== undefined && out < field.min)
        return fail(errors, path, `The ${label(path)} field must be at least ${field.min}.`)
      if (field.max !== undefined && out > field.max)
        return fail(errors, path, `The ${label(path)} field must not be greater than ${field.max}.`)
    }
    else if (wantsString && (typeof value === 'string' || typeof value === 'number')) {
      out = String(value)
      if (field.minLength !== undefined && out.length < field.minLength)
        return fail(errors, path, `The ${label(path)} field must be at least ${field.minLength} characters.`)
      if (field.maxLength !== undefined && out.length > field.maxLength)
        return fail(errors, path, `The ${label(path)} field must not be greater than ${field.maxLength} characters.`)
      if (pattern && !pattern.test(out))
        return fail(errors, path, `The ${label(path)} field format is invalid.`)
      if (field.format === 'email' && !EMAIL.test(out))
        return fail(errors, path, `The ${label(path)} field must be a valid email address.`)
    }
    else if (types !== '') {
      return fail(errors, path, `The ${label(path)} field must be ${expectation(types)}.`)
    }

    if (allowed && !allowed.has(out))
      return fail(errors, path, `The selected ${label(path)} is invalid.`)
    return out
  }
}

function compileObject(shape: ForgeField): Check {
  const fields = Object.entries(shape.props || {}).map(([name, field]) => ({
    name,
    check: compileField(field),
    required: (shape.required || []).includes(name),
  }))

  return (value, path, errors) => {
    const out: Record<string, unknown> = {}
    for (const { name, check, required } of fields) {
      const fieldPath = path ? `${path}.${name}` : name
      const given = value[name]
      if (given === undefined || (required && given === '')) {
        if (required)
          fail(errors, fieldPath, `The ${label(fieldPath)} field is required.`)
        continue
      }
      const cleaned = check(given, fieldPath, errors)
      if (cleaned !== undefined)
        out[name] = cleaned
    }
    return out
  }
}

function isNumeric(value: unknown): boolean {
  if (typeof value === 'number')
    return Number.isFinite(value)
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
}

function expectation(types: string): string {
  switch (types[0]) {
    case 's': return 'a string'
    case 'i': return 'an integer'
    case 'n': return 'a number'
    case 'b': return 'true or false'
    case 'a': return 'an array'
    default: return 'an object'
  }
}

function safeRegExp(source: string): RegExp | null {
  try {
    return new RegExp(source)
  }
  catch {
    return null
  }
}

export interface ValidationResult {
  data: Record<string, any>
  errors: ValidationErrors | null
}

const validators = new Map<string, (body: Record<string, any>) => ValidationResult>()

/** The validator for a named request shape, compiled on first use. */
export function validatorFor(requestName: string): (body: Record<string, any>) => ValidationResult {
  let validator = validators.get(requestName)
  if (!validator) {
    const check = compileObject(forgeRequest(requestName))
    validator = (body) => {
      const errors: ValidationErrors = {}
      const data = check(body, '', errors) as Record<string, any>
      for (const _field in errors)
        return { data, errors }
      return { data, errors: null }
    }
    validators.set(requestName, validator)
  }
  return validator
}
