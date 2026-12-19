import { readFileSync, writeFileSync } from 'node:fs'
import { defineCommand, log } from '@stacksjs/cli'
import { convertCompetitorConfig, type SourceConfigFormat } from '../Services/ConfigConverterService'

export default defineCommand({
  name: 'infra:convert',
  description: 'Convert vercel.json, netlify.toml, vapor.yml, fly.toml, render.yaml, railway.json, Procfile, docker-compose.yml, or wrangler.toml into Stacks config/cloud.ts',
  options: {
    '--from <format>': { description: 'Source format (vercel|netlify|vapor|fly|render|railway|heroku|docker-compose|wrangler)', default: 'vercel' },
    '--file <path>': { description: 'Path to source config file', default: 'vercel.json' },
    '--write <outPath>': { description: 'Optional output file path to write the generated config/cloud.ts', default: '' },
  },
  handle(options) {
    const format = options.from as SourceConfigFormat
    const raw = readFileSync(options.file, 'utf8')
    const out = convertCompetitorConfig(format, raw)
    if (options.write) {
      writeFileSync(String(options.write), out.tsCloudConfigCode, 'utf8')
      log.info(`Wrote generated Stacks cloud config to ${options.write}`)
    }
    else {
      log.info(out.tsCloudConfigCode)
    }
    if (out.warnings.length > 0) {
      log.warn(`Warnings:\n${out.warnings.map(w => `- ${w}`).join('\n')}`)
    }
  },
})
