/**
 * Ports Laravel's Forge SDK (laravel/forge-sdk, MIT) to TypeScript.
 *
 *   bun scripts/forge-port.ts <forge-sdk checkout> [forge-cli checkout]
 *
 * The SDK is a few hundred small methods that each build a URL and unwrap a
 * response, plus the tests that pin every one of those requests. Rather than
 * retype them (and drift), this reads the PHP and writes:
 *
 *   packages/sdk/src/forge/methods.ts    one method per SDK method, same name and arguments
 *   packages/sdk/src/forge/resources.ts  the resource classes and their helpers
 *   tests/forge/sdk-port.generated.test.ts  the SDK's own test suite
 *   tests/forge/cli-port.generated.test.ts  the Forge CLI's test suite (laravel/forge-cli, MIT),
 *                                           run against packages/forge-cli
 *
 * It understands the straight-line subset of PHP those files are written in.
 * Anything outside it is reported and left out, never guessed at; methods the
 * port cannot express (closures) are written by hand in client.ts.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

type Token = { k: 'var' | 'id' | 'num' | 'str' | 'op', v: string } | { k: 'tpl', v: string, parts: Array<string | Expr> }

const OPERATORS = ['?->', '===', '!==', '??=', '...', '->', '=>', '::', '??', '==', '!=', '<=', '>=', '&&', '||', '.=', '+=']

class Unsupported extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const c = source[i]!
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (source.startsWith('//', i) || c === '#') {
      i = source.indexOf('\n', i)
      if (i < 0)
        break
      continue
    }
    if (source.startsWith('/*', i)) {
      i = source.indexOf('*/', i) + 2
      continue
    }
    if (c === '$') {
      const name = /^\$\w+/.exec(source.slice(i))![0]
      tokens.push({ k: 'var', v: name.slice(1) })
      i += name.length
      continue
    }
    if (/\d/.test(c)) {
      const number = /^\d+(\.\d+)?/.exec(source.slice(i))![0]
      tokens.push({ k: 'num', v: number })
      i += number.length
      continue
    }
    if (/[A-Z_\\]/i.test(c)) {
      const word = /^[\w\\]+/.exec(source.slice(i))![0]
      tokens.push({ k: 'id', v: word })
      i += word.length
      continue
    }
    if (c === '\'') {
      let value = ''
      i++
      while (source[i] !== '\'') {
        if (source[i] === '\\' && (source[i + 1] === '\'' || source[i + 1] === '\\'))
          i++
        value += source[i++]
      }
      i++
      tokens.push({ k: 'str', v: value })
      continue
    }
    if (c === '"') {
      const parts: Array<string | Expr> = []
      let text = ''
      i++
      while (source[i] !== '"') {
        if (source[i] === '\\') {
          const next = source[i + 1]!
          text += next === 'n' ? '\n' : next === 't' ? '\t' : next
          i += 2
        }
        else if (source[i] === '{' && source[i + 1] === '$') {
          const end = source.indexOf('}', i)
          parts.push(text, parseExpression(source.slice(i + 1, end)))
          text = ''
          i = end + 1
        }
        else if (source[i] === '$' && /\w/.test(source[i + 1]!)) {
          const name = /^\$\w+/.exec(source.slice(i))![0]
          parts.push(text, { t: 'var', n: name.slice(1) })
          text = ''
          i += name.length
        }
        else {
          text += source[i++]
        }
      }
      i++
      parts.push(text)
      tokens.push(parts.length === 1 ? { k: 'str', v: text } : { k: 'tpl', v: '', parts })
      continue
    }
    const operator = OPERATORS.find(candidate => source.startsWith(candidate, i)) ?? c
    tokens.push({ k: 'op', v: operator })
    i += operator.length
  }
  return tokens
}

// ---------------------------------------------------------------------------
// Syntax tree
// ---------------------------------------------------------------------------

interface Arg { name?: string, v: Expr }

type Expr
  = | { t: 'lit', v: string | number | boolean | null }
    | { t: 'tpl', parts: Array<string | Expr> }
    | { t: 'arr', items: Array<{ k?: Expr, v: Expr }> }
    | { t: 'var', n: string }
    | { t: 'prop', on: Expr, n: string }
    | { t: 'idx', on: Expr, key: Expr }
    | { t: 'call', on?: Expr, n: string, args: Arg[] }
    | { t: 'static', cls: string, n: string, args?: Arg[] }
    | { t: 'new', cls: string, args: Arg[] }
    | { t: 'bin', op: string, l: Expr, r: Expr }
    | { t: 'not', v: Expr }
    | { t: 'cond', c: Expr, a: Expr, b: Expr }

type Stmt
  = | { t: 'expr', v: Expr }
    | { t: 'assign', to: Expr, op: string, v: Expr }
    | { t: 'return', v?: Expr }
    | { t: 'try', body: Stmt[], cls: string, e: string, handler: Stmt[] }
    | { t: 'foreach', it: Expr, key?: string, v: string, body: Stmt[] }
    | { t: 'if', c: Expr, body: Stmt[], otherwise?: Stmt[] }

const BINARY: Record<string, number> = { '??': 1, '||': 2, '&&': 3, '===': 4, '!==': 4, '==': 4, '!=': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, 'instanceof': 6, '.': 7, '+': 7, '-': 7, '*': 8 }

class Parser {
  private at = 0
  constructor(private readonly tokens: Token[]) {}

  get done(): boolean {
    return this.at >= this.tokens.length
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.at + offset]
  }

  private is(value: string, offset = 0): boolean {
    const token = this.peek(offset)
    return !!token && (token.k === 'op' || token.k === 'id') && token.v === value
  }

  private eat(value: string): void {
    if (!this.is(value))
      throw new Unsupported(`expected ${value}, found ${JSON.stringify(this.peek())}`)
    this.at++
  }

  private maybe(value: string): boolean {
    if (!this.is(value))
      return false
    this.at++
    return true
  }

  block(): Stmt[] {
    const statements: Stmt[] = []
    while (!this.done && !this.is('}'))
      statements.push(this.statement())
    return statements
  }

  private braces(): Stmt[] {
    this.eat('{')
    const body = this.block()
    this.eat('}')
    return body
  }

  private statement(): Stmt {
    if (this.maybe('try')) {
      const body = this.braces()
      this.eat('catch')
      this.eat('(')
      const cls = this.tokens[this.at++]!.v
      const e = this.tokens[this.at++]!.v
      this.eat(')')
      return { t: 'try', body, cls, e, handler: this.braces() }
    }
    if (this.maybe('foreach')) {
      this.eat('(')
      const it = this.expression()
      this.eat('as')
      let v = this.tokens[this.at++]!.v
      let key: string | undefined
      if (this.maybe('=>')) {
        key = v
        v = this.tokens[this.at++]!.v
      }
      this.eat(')')
      return { t: 'foreach', it, key, v, body: this.braces() }
    }
    if (this.maybe('if')) {
      this.eat('(')
      const c = this.expression()
      this.eat(')')
      const body = this.braces()
      return { t: 'if', c, body, otherwise: this.maybe('else') ? this.braces() : undefined }
    }
    if (this.maybe('return')) {
      if (this.maybe(';'))
        return { t: 'return' }
      const v = this.expression()
      this.eat(';')
      return { t: 'return', v }
    }
    const v = this.expression()
    for (const op of ['=', '??=', '.=', '+=']) {
      if (this.maybe(op)) {
        const value = this.expression()
        this.eat(';')
        return { t: 'assign', to: v, op, v: value }
      }
    }
    this.eat(';')
    return { t: 'expr', v }
  }

  expression(minimum = 0): Expr {
    let left = this.unary()
    for (;;) {
      const token = this.peek()
      if (!token || (token.k !== 'op' && token.k !== 'id'))
        break
      if (token.v === '?' && minimum === 0) {
        this.at++
        const a = this.expression()
        this.eat(':')
        left = { t: 'cond', c: left, a, b: this.expression() }
        continue
      }
      const power = BINARY[token.v]
      if (power === undefined || power < minimum)
        break
      this.at++
      // `??` groups to the right, everything else to the left.
      left = { t: 'bin', op: token.v, l: left, r: this.expression(token.v === '??' ? power : power + 1) }
    }
    return left
  }

  private unary(): Expr {
    if (this.maybe('!'))
      return { t: 'not', v: this.unary() }
    if (this.maybe('-'))
      return { t: 'bin', op: '-', l: { t: 'lit', v: 0 }, r: this.unary() }
    return this.postfix(this.primary())
  }

  private postfix(start: Expr): Expr {
    let expr = start
    for (;;) {
      if (this.maybe('->') || this.maybe('?->')) {
        const n = this.tokens[this.at++]!.v
        expr = this.is('(') ? { t: 'call', on: expr, n, args: this.args() } : { t: 'prop', on: expr, n }
      }
      else if (this.maybe('[')) {
        const key = this.expression()
        this.eat(']')
        expr = { t: 'idx', on: expr, key }
      }
      else {
        return expr
      }
    }
  }

  private args(): Arg[] {
    this.eat('(')
    const args: Arg[] = []
    while (!this.is(')')) {
      if (this.peek()!.k === 'id' && this.is(':', 1)) {
        const name = this.tokens[this.at]!.v
        this.at += 2
        args.push({ name, v: this.expression() })
      }
      else {
        args.push({ v: this.expression() })
      }
      if (!this.maybe(','))
        break
    }
    this.eat(')')
    return args
  }

  private primary(): Expr {
    const token = this.tokens[this.at++]
    if (!token)
      throw new Unsupported('unexpected end')
    if (token.k === 'var')
      return { t: 'var', n: token.v }
    if (token.k === 'num')
      return { t: 'lit', v: Number(token.v) }
    if (token.k === 'str')
      return { t: 'lit', v: token.v }
    if (token.k === 'tpl')
      return { t: 'tpl', parts: token.parts }
    if (token.k === 'op' && token.v === '(') {
      const inner = this.expression()
      this.eat(')')
      return inner
    }
    if (token.k === 'op' && token.v === '[') {
      const items: Array<{ k?: Expr, v: Expr }> = []
      while (!this.is(']')) {
        const first = this.expression()
        items.push(this.maybe('=>') ? { k: first, v: this.expression() } : { v: first })
        if (!this.maybe(','))
          break
      }
      this.eat(']')
      return { t: 'arr', items }
    }
    if (token.k === 'id') {
      const word = token.v
      if (word === 'true' || word === 'false')
        return { t: 'lit', v: word === 'true' }
      if (word === 'null')
        return { t: 'lit', v: null }
      if (word === 'function' || word === 'fn' || word === 'static')
        throw new Unsupported('closure')
      if (word === 'new') {
        const cls = this.tokens[this.at++]!.v
        if (cls === 'class')
          throw new Unsupported('anonymous class')
        return { t: 'new', cls, args: this.is('(') ? this.args() : [] }
      }
      if (this.maybe('::')) {
        const n = this.tokens[this.at++]!.v
        return this.is('(') ? { t: 'static', cls: word, n, args: this.args() } : { t: 'static', cls: word, n }
      }
      if (this.is('('))
        return { t: 'call', n: word, args: this.args() }
      if (/^[A-Z]/.test(word))
        return { t: 'static', cls: word, n: 'class' }
    }
    throw new Unsupported(`unexpected ${JSON.stringify(token)}`)
  }
}

function parseExpression(source: string): Expr {
  return new Parser(tokenize(source)).expression()
}

function parseBody(source: string): Stmt[] {
  const parser = new Parser(tokenize(source))
  const body = parser.block()
  if (!parser.done)
    throw new Unsupported('trailing code')
  return body
}

// ---------------------------------------------------------------------------
// PHP → TypeScript
// ---------------------------------------------------------------------------

/** Parameter order of the helpers PHP calls with named arguments. */
const SIGNATURES: Record<string, string[]> = {
  paginatedCollection: ['uri', 'class', 'organizationSlug', 'serverId', 'siteId', 'extra', 'query'],
  newResource: ['class', 'data', 'organizationSlug', 'serverId', 'siteId', 'extra', 'included'],
  transformCollection: ['collection', 'class', 'organizationSlug', 'serverId', 'siteId', 'extra', 'included'],
  CursorPaginator: ['items', 'nextCursor', 'perPage', 'forge', 'uri', 'class', 'organizationSlug', 'serverId', 'siteId', 'extra', 'query'],
  makePaginator: ['items', 'nextCursor', 'perPage', 'forge', 'uri', 'class', 'organizationSlug'],
  expectsSearch: ['question', 'answer', 'search', 'answers'],
}

/** Calls that answer at once; every other call on the SDK is a request. */
const SYNC = new Set(['newResource', 'transformCollection', 'normalizeIntegration', 'getTimeout', 'setTimeout', 'setApiKey', 'items', 'toArray', 'jsonSerialize', 'nextCursor', 'hasMorePages', 'perPage', 'count', 'included', 'errors', 'output', 'getMessage', 'lazy', 'lazyPages', 'getIterator', 'offsetExists', 'offsetGet', 'offsetSet', 'offsetUnset', 'camelCase'])

const FUNCTIONS: Record<string, string> = { is_array: 'php.isArray', count: 'php.count', json_encode: 'php.jsonEncode', json_decode: 'php.jsonDecode', iterator_to_array: 'await php.collect', array_key_exists: 'php.keyExists', isset: 'php.isset', is_null: 'php.isNull', array_map: 'php.map', array_keys: 'php.keys', array_values: 'php.values', is_string: 'php.isString', is_int: 'php.isInt', in_array: 'php.inArray', array_column: 'php.column', method_exists: 'php.methodExists', property_exists: 'php.propertyExists', strtotime: 'php.strtotime', date: 'php.date', get_class: 'php.getClass', array_merge: 'php.merge', is_bool: 'php.isBool', str_contains: 'php.strContains', empty: 'php.empty' }

type Mode = 'client' | 'resource' | 'test' | 'cli'

/** The SDK's method names by their lower-case spelling. */
const METHOD_NAMES = new Map<string, string>()

class Emitter {
  /** Names the emitted code referred to, so the caller can check they exist. */
  readonly classes = new Set<string>()
  constructor(private readonly mode: Mode, private readonly known: Set<string>) {}

  private cls(name: string): string {
    let short = name.split('\\').pop()!
    // The SDK's tests subclass Forge only to reach a protected method that is public here.
    if (short === 'TestableForge' || short === 'ForgeClient')
      short = 'Forge'
    if (short === 'Exception' && this.mode === 'cli')
      return 'Error'
    this.classes.add(short)
    if (!this.known.has(short))
      throw new Unsupported(`class ${short}`)
    if (this.mode === 'test' || this.mode === 'cli')
      return `F.${short}`
    return this.mode === 'client' && short !== 'CursorPaginator' && short !== 'LogKey' ? `R.${short}` : short
  }

  private args(name: string, args: Arg[]): string {
    const order = SIGNATURES[name]
    if (!args.some(arg => arg.name) || !order)
      return args.map(arg => this.expr(arg.v)).join(', ')
    const slots: string[] = []
    args.forEach((arg, index) => {
      const slot = arg.name ? order.indexOf(arg.name) : index
      if (slot < 0)
        throw new Unsupported(`named argument ${arg.name}`)
      // A paginator of nothing in particular: PHP passes an empty class name.
      slots[slot] = order[slot] === 'class' && arg.v.t === 'lit' && arg.v.v === '' ? this.cls('Resource') : this.expr(arg.v)
    })
    return Array.from(slots, slot => slot ?? 'undefined').join(', ')
  }

  expr(e: Expr): string {
    switch (e.t) {
      case 'lit':
        return typeof e.v === 'string' ? quote(e.v) : String(e.v)
      case 'tpl':
        return `\`${e.parts.map(part => typeof part === 'string' ? part.replace(/[`\\]|\$\{/g, '\\$&') : `\${${this.expr(part)}}`).join('')}\``
      case 'arr':
        if (e.items.some(item => item.k))
          return `{ ${e.items.map(item => `${item.k!.t === 'lit' ? key(String(item.k!.v)) : `[${this.expr(item.k!)}]`}: ${this.expr(item.v)}`).join(', ')} }`
        return `[${e.items.map(item => this.expr(item.v)).join(', ')}]`
      case 'var':
        return e.n === 'this' ? (this.mode === 'test' || this.mode === 'cli' ? 't' : 'this') : safe(e.n)
      case 'prop':
        if (this.mode === 'cli' && e.n === 'app' && e.on.t === 'var' && e.on.n === 'this')
          throw new Unsupported('reaches into the Laravel container')
        // An enum case's backing value: the port's enums are their values.
        if (e.n === 'value' && this.mode === 'client')
          return this.expr(e.on)
        return `${this.expr(e.on)}.${e.n}`
      case 'idx':
        if (this.mode === 'test' || this.mode === 'cli')
          return `php.at(${this.expr(e.on)}, ${this.expr(e.key)})`
        return e.key.t === 'lit' && typeof e.key.v === 'string' && /^[A-Z_]\w*$/i.test(e.key.v) ? `${this.expr(e.on)}?.${e.key.v}` : `${this.expr(e.on)}?.[${this.expr(e.key)}]`
      case 'call': {
        if (!e.on) {
          const fn = (this.mode === 'cli' ? CLI_FUNCTIONS[e.n] : undefined) ?? FUNCTIONS[e.n]
          if (!fn)
            throw new Unsupported(`function ${e.n}()`)
          return `${fn}(${e.args.map(arg => this.expr(arg.v)).join(', ')})`
        }
        if (e.n === 'getMessage')
          return `${this.expr(e.on)}.message`
        // Mock set-up and command expectations are plain chained calls; only running the command waits.
        if (this.mode === 'cli')
          return `${this.expr(e.on)}.${e.n}(${this.args(e.n, e.args)})`
        // PHP does not care about the case of a method name; JavaScript does.
        const name = METHOD_NAMES.get(e.n.toLowerCase()) ?? e.n
        const call = `${this.expr(e.on)}.${name}(${this.args(e.n, e.args)})`
        const helper = this.mode === 'test' && e.on.t === 'var' && e.on.n === 'this' && e.n !== 'makePaginator'
        return SYNC.has(e.n) || helper ? call : `(await ${call})`
      }
      case 'static':
        if (e.n === 'class')
          return this.cls(e.cls)
        if (e.args && this.mode === 'cli' && e.cls === 'File' && e.n === 'shouldReceive')
          return `t.files.shouldReceive(${this.args(e.n, e.args)})`
        if (e.args && this.mode === 'cli' && e.cls === 'Mockery' && e.n === 'mock')
          return `t.mock(${this.args(e.n, e.args)})`
        if (e.args && this.mode === 'cli' && e.cls === 'Mockery' && e.n === 'type')
          return 't.any()'
        if (e.args)
          throw new Unsupported(`static call ${e.cls}::${e.n}()`)
        return `${this.cls(e.cls)}.${e.n}`
      case 'new': {
        const short = e.cls.split('\\').pop()!
        if (short === 'Response' && this.mode === 'test')
          return `t.response(${e.args.map(arg => this.expr(arg.v)).join(', ')})`
        return `new ${this.cls(e.cls)}(${this.args(short, e.args)})`
      }
      case 'bin':
        // The port's enums are plain strings, so there is nothing to unwrap.
        if (e.op === 'instanceof' && e.r.t === 'static' && e.r.cls === 'LogKey')
          return 'false'
        if (e.op === 'instanceof') {
          return `(${this.expr(e.l)} instanceof ${this.expr(e.r)})`
        }
        return `(${this.expr(e.l)} ${e.op === '.' ? '+' : e.op} ${this.expr(e.r)})`
      case 'not':
        return `!${this.expr(e.v)}`
      case 'cond': {
        const condition = this.expr(e.c)
        return condition === 'false' ? this.expr(e.b) : `(${condition} ? ${this.expr(e.a)} : ${this.expr(e.b)})`
      }
    }
  }

  /** Variables a body assigns: PHP scopes them to the function, so they are declared up front. */
  locals(body: Stmt[], found = new Set<string>()): Set<string> {
    for (const stmt of body) {
      if (stmt.t === 'assign' && stmt.to.t === 'var')
        found.add(safe(stmt.to.n))
      if (stmt.t === 'try') {
        found.add(safe(stmt.e))
        this.locals(stmt.body, found)
        this.locals(stmt.handler, found)
      }
      if (stmt.t === 'foreach' || stmt.t === 'if') {
        this.locals(stmt.body, found)
        if (stmt.t === 'if' && stmt.otherwise)
          this.locals(stmt.otherwise, found)
      }
    }
    return found
  }

  stmts(body: Stmt[], indent: string): string {
    return body.map(stmt => this.stmt(stmt, indent)).join('\n')
  }

  private stmt(s: Stmt, indent: string): string {
    const inner = `${indent}  `
    switch (s.t) {
      case 'expr':
        if (this.mode === 'cli' && runsCommand(s.v))
          return `${indent}await ${this.expr(s.v)}.run()`
        return `${indent}${this.expr(s.v).replace(/^\((await [\s\S]*)\)$/, '$1')}`
      case 'assign':
        if (s.to.t === 'idx' && this.mode !== 'client' && this.mode !== 'resource')
          throw new Unsupported('assignment into an array')
        return `${indent}${this.expr(s.to)} ${s.op === '.=' ? '+=' : s.op} ${this.expr(s.v)}`
      case 'return':
        return `${indent}return${s.v ? ` ${this.expr(s.v)}` : ''}`
      case 'try':
        return `${indent}try {\n${this.stmts(s.body, inner)}\n${indent}}\n${indent}catch (caught) {\n${inner}if (!(caught instanceof ${this.cls(s.cls)}))\n${inner}  throw caught\n${inner}${safe(s.e)} = caught\n${this.stmts(s.handler, inner)}\n${indent}}`
      case 'foreach':
        return `${indent}for (const ${s.key ? `[${safe(s.key)}, ${safe(s.v)}]` : safe(s.v)} of await php.${s.key ? 'entries' : 'collect'}(${this.expr(s.it)})) {\n${this.stmts(s.body, inner)}\n${indent}}`
      case 'if':
        return `${indent}if (${this.expr(s.c)}) {\n${this.stmts(s.body, inner)}\n${indent}}${s.otherwise ? `\n${indent}else {\n${this.stmts(s.otherwise, inner)}\n${indent}}` : ''}`
    }
  }
}

const CLI_FUNCTIONS: Record<string, string> = { expect: 'expect', fakePaginator: 't.fakePaginator', getcwd: 'process.cwd' }

/** Whether a statement is `$this->artisan(...)` with its expectations chained on. */
function runsCommand(e: Expr): boolean {
  return e.t === 'call' && !!e.on && (e.n === 'artisan' && e.on.t === 'var' && e.on.n === 'this' || runsCommand(e.on))
}

const RESERVED = new Set(['default', 'delete', 'class', 'function', 'new', 'package', 'export', 'import', 'in', 'var', 'let', 'const', 'enum'])
const safe = (name: string): string => RESERVED.has(name) ? `${name}_` : name
const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, '\\\'').replace(/\n/g, '\\n')}'`
const key = (name: string): string => /^[A-Z_]\w*$/i.test(name) ? name : quote(name)

// ---------------------------------------------------------------------------
// Reading PHP classes
// ---------------------------------------------------------------------------

interface PhpParam { name: string, type: string, fallback?: string }
interface PhpMethod { name: string, params: PhpParam[], returns: string, body: string, visibility: string }
interface PhpProperty { name: string, type: string, fallback?: string }

function stripComments(source: string): string {
  return source.replace(/\/\*\*[\s\S]*?\*\//g, '')
}

function methodsOf(source: string): PhpMethod[] {
  const methods: PhpMethod[] = []
  const pattern = /(public|protected|private) function (\w+)\(([\s\S]*?)\)(?:: ([\w?|\\]+))?\s*\{\n([\s\S]*?)\n {4}\}/g
  for (const match of stripComments(source).matchAll(pattern)) {
    methods.push({
      visibility: match[1]!,
      name: match[2]!,
      params: match[3]!.split(',').map(part => part.trim()).filter(Boolean).map((part) => {
        const [, type = 'mixed', name, fallback] = /^(?:([\w?|\\]+) )?\$(\w+)(?: = (.+))?$/.exec(part)!
        return { name: name!, type, fallback }
      }),
      returns: match[4] ?? 'mixed',
      body: match[5]!,
    })
  }
  return methods
}

function propertiesOf(source: string): PhpProperty[] {
  return [...stripComments(source).matchAll(/^ {4}public ([\w?|\\]+) \$(\w+)(?: = (.+))?;/gm)]
    .map(match => ({ type: match[1]!, name: match[2]!, fallback: match[3] }))
}

function tsType(type: string, resources: Set<string>): string {
  const nullable = type.startsWith('?')
  const one = (name: string): string => {
    const short = name.split('\\').pop()!
    if (short === 'int' || short === 'float')
      return 'number'
    if (short === 'bool')
      return 'boolean'
    if (short === 'string' || short === 'LogKey')
      return 'string'
    if (short === 'array')
      return 'any'
    if (short === 'void' || short === 'null')
      return short
    if (short === 'CursorPaginator')
      return 'CursorPaginator'
    if (short === 'static' || short === 'self')
      return 'this'
    return resources.has(short) ? short : 'any'
  }
  const parts = [...new Set(type.replace(/^\?/, '').split('|').map(one))]
  if (parts.includes('any'))
    return 'any'
  return parts.join(' | ') + (nullable ? ' | null' : '')
}

function tsDefault(fallback: string | undefined, type: string): string {
  if (fallback === undefined)
    return ''
  if (fallback === '[]')
    return type.includes('array') ? ' = {}' : ' = []'
  return ` = ${new Emitter('client', new Set()).expr(parseExpression(fallback))}`
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

const sdk = process.argv[2]
const cli = process.argv[3]
if (!sdk)
  throw new Error('usage: bun scripts/forge-port.ts <forge-sdk checkout> [forge-cli checkout]')

const root = join(import.meta.dir, '..')
const read = (path: string): string => readFileSync(join(sdk, path), 'utf8')
const BANNER = `/**
 * Generated by scripts/forge-port.ts from laravel/forge-sdk (MIT License,
 * Copyright (c) Mohamed Said, Copyright (c) Taylor Otwell). Do not edit by
 * hand: change the generator and run it again.
 */`
const skipped: string[] = []

/** Tests that cannot hold here, and why. */
const NOT_APPLICABLE: Record<string, string> = {
  test_server_with_included_tags: 'reads the raw included list as a property; a JavaScript object cannot have a property and a method of one name, and included() is the method',
}

// Resources ------------------------------------------------------------------

const resourceFiles = readdirSync(join(sdk, 'src/Resources')).filter(file => file.endsWith('.php') && file !== 'Resource.php').sort()
const resourceNames = new Set<string>()
const constantClasses: string[] = []
for (const file of resourceFiles) {
  const source = read(`src/Resources/${file}`)
  if (/extends Resource/.test(source))
    resourceNames.add(basename(file, '.php'))
}
const EXCEPTIONS = ['ValidationException', 'ForbiddenException', 'NotFoundException', 'FailedActionException', 'RateLimitExceededException', 'TimeoutException']
const knownInResources = new Set([...resourceNames, 'CursorPaginator'])

let resourcesOut = `${BANNER}\n/* eslint-disable */\nimport type { CursorPaginator } from './client'\nimport { Resource } from './client'\nimport { php } from './php'\n`
for (const file of resourceFiles) {
  const name = basename(file, '.php')
  const source = read(`src/Resources/${file}`)
  if (!resourceNames.has(name)) {
    const constants = [...source.matchAll(/const (\w+) = (.+);/g)]
    constantClasses.push(name)
    resourcesOut += `\nexport const ${name} = {\n${constants.map(match => `  ${match[1]}: ${new Emitter('resource', knownInResources).expr(parseExpression(match[2]!))},`).join('\n')}\n} as const\n`
    continue
  }
  const properties = propertiesOf(source)
  resourcesOut += `\nexport class ${name} extends Resource {\n`
  resourcesOut += `  static override props: Record<string, [string, unknown?]> = { ${properties.map(p => `${p.name}: [${quote(p.fallback === 'null' && !p.type.startsWith('?') ? `?${p.type}` : p.type)}${p.fallback && p.fallback !== 'null' ? `, ${p.fallback}` : ''}]`).join(', ')} }\n`
  for (const property of properties)
    resourcesOut += `  declare ${property.name}: ${tsType(property.type, resourceNames)}${property.fallback === 'null' && !property.type.startsWith('?') ? ' | null' : ''}\n`
  for (const method of methodsOf(source)) {
    try {
      const emitter = new Emitter('resource', knownInResources)
      const body = parseBody(method.body)
      const locals = [...emitter.locals(body)].filter(local => !method.params.some(param => param.name === local))
      const code = emitter.stmts(body, '    ')
      const returns = tsType(method.returns, resourceNames)
      resourcesOut += `\n  async ${method.name}(${method.params.map(param => `${safe(param.name)}: ${tsType(param.type, resourceNames)}${tsDefault(param.fallback, param.type)}`).join(', ')}): Promise<${returns}> {\n${locals.length ? `    let ${locals.map(local => `${local}: any`).join(', ')}\n` : ''}${code}\n  }\n`
    }
    catch (error) {
      if (!(error instanceof Unsupported))
        throw error
      skipped.push(`resource ${name}::${method.name} (${error.message})`)
    }
  }
  resourcesOut += '}\n'
}
writeFileSync(join(root, 'packages/sdk/src/forge/resources.ts'), resourcesOut)

// Methods --------------------------------------------------------------------

const actionFiles = readdirSync(join(sdk, 'src/Actions')).filter(file => file.endsWith('.php')).sort()
/** Written by hand in client.ts: they wait on a closure, which the port does not translate. */
const BY_HAND = new Set(['normalizeIntegration', 'createServer', 'createDatabase', 'createDatabaseUser'])
let methodCount = 0
let methodsOut = `${BANNER}\n/* eslint-disable */\nimport { CursorPaginator, ForgeHttp } from './client'\nimport { php } from './php'\nimport * as R from './resources'\n\nexport class ForgeActions extends ForgeHttp {`
const knownInClient = new Set([...resourceNames, 'CursorPaginator', 'LogKey'])
for (const file of actionFiles) {
  for (const method of methodsOf(read(`src/Actions/${file}`)))
    METHOD_NAMES.set(method.name.toLowerCase(), method.name)
}
for (const file of actionFiles) {
  methodsOut += `\n  // ${basename(file, '.php').replace(/^Manages/, '')}\n`
  for (const method of methodsOf(read(`src/Actions/${file}`))) {
    if (BY_HAND.has(method.name))
      continue
    try {
      const emitter = new Emitter('client', knownInClient)
      const body = parseBody(method.body)
      const locals = [...emitter.locals(body)].filter(local => !method.params.some(param => param.name === local))
      const code = emitter.stmts(body, '    ')
      let returns = tsType(method.returns, resourceNames)
      if (resourceNames.has(returns))
        returns = `R.${returns}`
      if (returns === 'CursorPaginator') {
        const of = /paginatedCollection\([^,]+, R\.(\w+)/.exec(code)?.[1]
        returns = of ? `CursorPaginator<R.${of}>` : 'CursorPaginator<any>'
      }
      methodsOut += `\n  async ${method.name}(${method.params.map(param => `${safe(param.name)}: ${tsType(param.type, resourceNames)}${tsDefault(param.fallback, param.type)}`).join(', ')}): Promise<${returns}> {\n${locals.length ? `    let ${locals.map(local => `${local}: any`).join(', ')}\n` : ''}${code}\n  }\n`
      methodCount++
    }
    catch (error) {
      if (!(error instanceof Unsupported))
        throw error
      skipped.push(`method ${method.name} (${error.message})`)
    }
  }
}
methodsOut += '}\n'
writeFileSync(join(root, 'packages/sdk/src/forge/methods.ts'), methodsOut)

// Tests ----------------------------------------------------------------------

const knownInTests = new Set([...resourceNames, ...constantClasses, ...EXCEPTIONS, 'CursorPaginator', 'LogKey', 'Forge', 'Resource'])
let testCount = 0
let testsOut = `${BANNER}\n/* eslint-disable */\nimport { describe, it } from 'bun:test'\nimport * as F from '../../packages/sdk/src/forge'\nimport { php, SdkTestCase } from './sdk-port.harness'\n`
for (const file of ['ForgeSDKTest.php', 'CursorPaginatorTest.php', 'JsonApiResponseTest.php']) {
  testsOut += `\ndescribe('forge-sdk ${basename(file, '.php')}', () => {\n`
  for (const method of methodsOf(read(`tests/${file}`))) {
    if (!method.name.startsWith('test_'))
      continue
    if (NOT_APPLICABLE[method.name]) {
      skipped.push(`test ${basename(file, '.php')}::${method.name} (${NOT_APPLICABLE[method.name]})`)
      continue
    }
    try {
      const emitter = new Emitter('test', knownInTests)
      const body = parseBody(method.body)
      const locals = [...emitter.locals(body)]
      const code = emitter.stmts(body, '      ')
      testsOut += `  it(${quote(method.name.slice(5).replace(/_/g, ' '))}, async () => {\n    const t = new SdkTestCase()\n    await t.run(async () => {\n${locals.length ? `      let ${locals.map(local => `${local}: any`).join(', ')}\n` : ''}${code}\n    })\n  })\n\n`
      testCount++
    }
    catch (error) {
      if (!(error instanceof Unsupported))
        throw error
      skipped.push(`test ${basename(file, '.php')}::${method.name} (${error.message})`)
    }
  }
  testsOut += '})\n'
}
writeFileSync(join(root, 'tests/forge/sdk-port.generated.test.ts'), testsOut)

console.log(`forge-sdk port: ${methodCount} methods, ${resourceNames.size} resources, ${testCount} tests`)

// The Forge CLI's tests ---------------------------------------------------------

if (cli) {
  /** Tests of things this CLI leaves out on purpose. */
  const CLI_NOT_APPLICABLE: Record<string, string> = {
    'CommandTest.php': 'the version check phones Packagist for a newer forge-cli; this CLI makes no such call',
  }
  /**
   * Tests of behaviour this CLI changes on purpose. Each is left out here
   * and its replacement is in tests/forge/cli.test.ts.
   */
  const SHELL_PASSWORD = 'puts the password on the ssh command line, where it shows in process lists and breaks on a quote; this CLI hands it over on standard input'
  const CLI_DIFFERENT: Record<string, string> = {
    'can open shell connections to mysql databases': SHELL_PASSWORD,
    'can open shell connections to postgres databases': SHELL_PASSWORD,
    'exit code gets returned': SHELL_PASSWORD,
    'can open shell connections with custom database name and user': SHELL_PASSWORD,
  }
  const knownInCli = new Set([...resourceNames, ...EXCEPTIONS, 'CursorPaginator', 'Forge', 'Resource'])
  const BLOCK = /^(it|test|beforeEach)\((?:'((?:[^'\\]|\\.)*)', )?function \(\) \{\n([\s\S]*?)\n\}\)(?:->throws\(('(?:[^'\\]|\\.)*')\))?(->with\()?/gm
  let cliCount = 0
  let cliOut = `${BANNER.replace('laravel/forge-sdk', 'laravel/forge-cli').replace('Mohamed Said, Copyright (c) Taylor Otwell', 'Taylor Otwell')}\n/* eslint-disable */\nimport { describe, expect, it } from 'bun:test'\nimport * as F from '../../packages/sdk/src/forge'\nimport { php } from '../../packages/sdk/src/forge/php'\nimport { CliTestCase } from './cli-port.harness'\n`
  for (const file of readdirSync(join(cli, 'tests/Feature')).filter(name => name.endsWith('.php')).sort()) {
    const source = readFileSync(join(cli, 'tests/Feature', file), 'utf8')
    if (CLI_NOT_APPLICABLE[file]) {
      skipped.push(`cli test file ${file} (${CLI_NOT_APPLICABLE[file]})`)
      continue
    }
    let setup = ''
    let tests = ''
    for (const [, kind, name, body, throws, dataset] of source.matchAll(BLOCK)) {
      try {
        if (dataset)
          throw new Unsupported('dataset')
        const emitter = new Emitter('cli', knownInCli)
        const statements = parseBody(body!)
        const locals = [...emitter.locals(statements)]
        const code = `${locals.length ? `      let ${locals.map(local => `${local}: any`).join(', ')}\n` : ''}${emitter.stmts(statements, '      ')}`
        if (kind === 'beforeEach') {
          setup = code
          continue
        }
        if (CLI_DIFFERENT[name!]) {
          skipped.push(`cli test ${basename(file, '.php')}: ${name} (${CLI_DIFFERENT[name!]})`)
          continue
        }
        tests += `  it(${quote(name!.replace(/\\'/g, '\''))}, async () => {\n    const t = new CliTestCase()\n    await t.run(async () => {\n${setup ? '      await setup(t)\n' : ''}${code}\n    }${throws ? `, ${throws}` : ''})\n  })\n\n`
        cliCount++
      }
      catch (error) {
        if (!(error instanceof Unsupported))
          throw error
        skipped.push(`cli test ${basename(file, '.php')}: ${name ?? kind} (${error.message})`)
      }
    }
    cliOut += `\ndescribe('forge-cli ${basename(file, '.php')}', () => {\n${setup ? `  const setup = async (t: CliTestCase) => {\n${setup}\n  }\n\n` : ''}${tests}})\n`
  }
  writeFileSync(join(root, 'tests/forge/cli-port.generated.test.ts'), cliOut)
  console.log(`forge-cli port: ${cliCount} tests`)
}
if (skipped.length)
  console.log(`not ported (${skipped.length}):\n  ${skipped.join('\n  ')}`)
