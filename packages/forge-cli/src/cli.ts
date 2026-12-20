#!/usr/bin/env bun
import process from 'node:process'
import { run } from './index'

process.exitCode = await run(process.argv.slice(2))
