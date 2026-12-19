/**
 * The handful of PHP built-ins the ported Forge SDK leans on, with PHP's
 * meaning: an "array" is a list or a keyed map, and both count as arrays.
 */
const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null

/** Things that hold a page of items and know how to hand them over. */
const itemsOf = (value: any): any[] | null => typeof value?.items === 'function' ? value.items() : null

export const php = {
  isArray: (value: unknown): boolean => isObject(value) && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype),
  isString: (value: unknown): boolean => typeof value === 'string',
  isInt: (value: unknown): boolean => Number.isInteger(value),
  isBool: (value: unknown): boolean => typeof value === 'boolean',
  isNull: (value: unknown): boolean => value === null || value === undefined,
  isset: (...values: unknown[]): boolean => values.every(value => value !== null && value !== undefined),
  empty: (value: unknown): boolean => !value || value === '0' || (isObject(value) && php.count(value) === 0),
  count: (value: any): number => itemsOf(value)?.length ?? (Array.isArray(value) ? value.length : Object.keys(value ?? {}).length),
  at: (value: any, key: string | number): any => (itemsOf(value) ?? value)?.[key],
  keyExists: (key: string | number, value: any): boolean => isObject(value) && key in value,
  keys: (value: any): any[] => Array.isArray(value) ? value.map((_, index) => index) : Object.keys(value ?? {}),
  values: (value: any): any[] => Object.values(value ?? {}),
  inArray: (needle: unknown, haystack: any): boolean => Object.values(haystack ?? {}).includes(needle),
  map: (callback: (value: any) => any, value: any): any[] => Object.values(value ?? {}).map(callback),
  column: (rows: any, name: string): any[] => Object.values(rows ?? {}).map((row: any) => row?.[name]),
  merge: (...values: any[]): any => values.every(Array.isArray) ? values.flat() : Object.assign({}, ...values),
  jsonEncode: (value: unknown): string => JSON.stringify(value),
  jsonDecode: (text: string, _associative?: boolean): any => {
    try {
      return JSON.parse(text)
    }
    catch {
      return null
    }
  },
  strContains: (haystack: string, needle: string): boolean => haystack.includes(needle),
  methodExists: (value: any, name: string): boolean => typeof value?.[name] === 'function',
  propertyExists: (value: any, name: string): boolean => isObject(value) && (name in value || name in ((value.constructor as any)?.props ?? {})),
  getClass: (value: any): unknown => value?.constructor,
  date: (_format?: string): string => new Date().toISOString(),
  strtotime: (text: string): number => Math.floor(Date.parse(text) / 1000),
  /** Everything an iterable yields, for arrays, paginators and lazy generators alike. */
  collect: async (value: any, _preserveKeys?: boolean): Promise<any[]> => {
    const items = itemsOf(value)
    if (items)
      return items
    if (value && typeof value[Symbol.asyncIterator] === 'function') {
      const all: any[] = []
      for await (const item of value)
        all.push(item)
      return all
    }
    return Array.isArray(value) ? value : Object.values(value ?? {})
  },
  entries: async (value: any): Promise<Array<[any, any]>> => {
    const items = itemsOf(value) ?? value
    return Array.isArray(items) ? items.map((item, index) => [index, item]) : Object.entries(items ?? {})
  },
}
