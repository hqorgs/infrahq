/**
 * What a command says and asks. The terminal implementation is plain on
 * purpose: one message per line, readable in a log, coloured only on a TTY.
 */
import { createInterface } from 'node:readline'
import { abort } from './support'

export interface CliIO {
  line: (text: string) => void
  info: (text: string) => void
  warning: (text: string) => void
  error: (text: string) => void
  table: (headers: string[], rows: unknown[][]) => void
  /** Run `task` while showing `label`. */
  spin: <T>(task: () => T | Promise<T>, label: string) => Promise<T>
  text: (label: string, fallback?: string) => Promise<string>
  password: (label: string) => Promise<string>
  confirm: (label: string, fallback?: boolean) => Promise<boolean>
  /** Pick one of the options `find` returns for what was typed; resolves to its key. */
  search: (label: string, find: (value: string) => Record<string, string>) => Promise<string>
  select: (label: string, choices: Record<string, string>) => Promise<string>
}

/** Strip the console tags the Forge CLI writes its lines with. */
export const plain = (text: string): string => text.replace(/<(?:fg|bg|options)=[^>]*>|<\/?(?:comment|info|error|question)>|<\/>/g, '')

export class TerminalIO implements CliIO {
  private readonly colour: boolean
  private readonly interactive: boolean

  constructor(private readonly out: NodeJS.WriteStream = process.stdout, private readonly input: NodeJS.ReadStream = process.stdin) {
    this.colour = !!out.isTTY && !process.env.NO_COLOR
    this.interactive = !!input.isTTY
  }

  private paint(code: number, text: string): string {
    return this.colour ? `\u001B[${code}m${text}\u001B[0m` : text
  }

  line(text: string): void {
    this.out.write(`${plain(text)}\n`)
  }

  info(text: string): void {
    this.out.write(`${this.paint(32, text)}\n`)
  }

  warning(text: string): void {
    this.out.write(`${this.paint(33, text)}\n`)
  }

  error(text: string): void {
    process.stderr.write(`${this.paint(31, text)}\n`)
  }

  table(headers: string[], rows: unknown[][]): void {
    const cells = rows.map(row => row.map(cell => String(cell ?? '')))
    const widths = headers.map((header, column) => Math.max(header.length, ...cells.map(row => (row[column] ?? '').length)))
    const format = (row: string[]): string => `  ${row.map((cell, column) => cell.padEnd(widths[column]!)).join('   ').trimEnd()}`
    this.out.write(`\n${this.paint(33, format(headers))}\n${cells.map(format).join('\n')}${cells.length ? '\n' : ''}\n`)
  }

  async spin<T>(task: () => T | Promise<T>, label: string): Promise<T> {
    if (!this.out.isTTY)
      return task()
    this.out.write(`${this.paint(90, `${label}...`)}`)
    try {
      return await task()
    }
    finally {
      this.out.write('\r\u001B[2K')
    }
  }

  private ask(question: string, hidden = false): Promise<string> {
    if (!this.interactive)
      abort(1, `${plain(question)}: this needs an answer, and there is no terminal to ask on. Pass it as an argument or option.`)
    const prompt = createInterface({ input: this.input, output: this.out, terminal: true })
    if (hidden) {
      // Echo nothing once the question is on screen.
      const write = (prompt as unknown as { _writeToOutput: (text: string) => void })._writeToOutput.bind(prompt)
      let asked = false
      ;(prompt as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = (text) => {
        if (!asked)
          write(text)
        asked = true
      }
    }
    return new Promise((resolve) => {
      prompt.question(`${this.paint(36, '?')} ${question} `, (answer) => {
        prompt.close()
        if (hidden)
          this.out.write('\n')
        resolve(answer.trim())
      })
    })
  }

  async text(label: string, fallback = ''): Promise<string> {
    return (await this.ask(fallback ? `${label} [${fallback}]:` : `${label}:`)) || fallback
  }

  async password(label: string): Promise<string> {
    return this.ask(`${label}:`, true)
  }

  async confirm(label: string, fallback = true): Promise<boolean> {
    const answer = (await this.ask(`${label} ${fallback ? '[Y/n]' : '[y/N]'}`)).toLowerCase()
    return answer === '' ? fallback : answer === 'y' || answer === 'yes'
  }

  async search(label: string, find: (value: string) => Record<string, string>): Promise<string> {
    for (;;) {
      const matches = Object.entries(find(await this.ask(`${label} (type to filter, Enter for all):`)))
      if (matches.length === 1)
        return matches[0]![0]
      if (matches.length === 0) {
        this.warning('Nothing matches. Try again.')
        continue
      }
      return this.pick(matches)
    }
  }

  async select(label: string, choices: Record<string, string>): Promise<string> {
    this.out.write(`${label}\n`)
    return this.pick(Object.entries(choices))
  }

  private async pick(entries: Array<[string, string]>): Promise<string> {
    entries.forEach(([, name], index) => this.out.write(`  ${this.paint(90, `${index + 1}.`)} ${name}\n`))
    for (;;) {
      const chosen = entries[Number(await this.ask('Number:')) - 1]
      if (chosen)
        return chosen[0]
      this.warning(`Enter a number from 1 to ${entries.length}.`)
    }
  }
}
