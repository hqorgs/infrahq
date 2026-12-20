/**
 * Recipes: scripts kept by the organization and run across servers, plus the
 * built-in ones InfraHQ ships.
 */
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import { BUILTIN_SERVER_RECIPES } from '../../../ForgeServerService'
import { recordEvent, serverById } from '../context'
import { idParam, mustExist, rowList } from '../engine'
import { invalidField, notFound } from '../http'
import { on } from '../registry'
import { act, isLinked } from '../remote'
import * as scripts from '../remote-scripts'
import { resource } from '../resource'
import { findRecord, insertRecord, listRecords, patchRecord, timestamp } from '../store'

export const recipeApi = resource({
  kind: 'recipe',
  route: '@/recipes',
  param: 'recipe',
  ops: 'lcrud',
  create: call => ({ name: call.body.name, data: { script: call.body.script, user: call.body.user, team_id: call.body.team_id ?? null } }),
  update: (call, row) => ({
    name: call.body.name ?? row.name,
    data: { script: call.body.script ?? row.data.script, user: call.body.user ?? row.data.user },
  }),
  attrs: row => ({ name: row.name, script: row.data.script, user: row.data.user, created_at: row.createdAt, updated_at: row.updatedAt }),
})

function runItem(call: ForgeCall, recipeId: number, row: ForgeRow): ForgeItem {
  return {
    id: row.id,
    attrs: {
      server_id: row.serverId,
      executed_by: row.data.executed_by ?? null,
      recipe_id: recipeId,
      status: row.status,
      output: row.data.output,
      started_at: row.createdAt,
      finished_at: row.data.finished_at,
    },
    self: `orgs/${call.org.slug}/recipes/${recipeId}/runs/${row.id}`,
  }
}

/**
 * Queue a script on each of the given servers. Server ids are checked before
 * anything is recorded, so a bad id fails the whole run rather than half of it.
 */
function run(call: ForgeCall, recipe: { id: number, name: string, script: string, user: string }, kind: string): void {
  const serverIds = call.body.servers as number[]
  const servers = serverIds.map((id, index) => {
    try {
      return serverById(call.org.teamId, id)
    }
    catch {
      throw invalidField(`servers.${index}`, `The selected servers.${index} is invalid.`)
    }
  })
  const now = timestamp()
  for (const server of servers) {
    if (isLinked(server)) {
      // The script really runs, as the user it names, and the run is
      // `running` until it has.
      const row = insertRecord({
        teamId: call.org.teamId,
        kind,
        serverId: server.id,
        parentId: recipe.id,
        status: 'running',
        data: { output: '', finished_at: null, script: recipe.script, user: recipe.user },
      })
      act(call, server, `Running recipe ${recipe.name}.`, {
        timeoutMs: 30 * 60_000,
        script: () => scripts.recipe(recipe.user, recipe.script),
        progress: output => void patchRecord(row.id, { data: { output } }),
        done: result => void patchRecord(row.id, { status: result.ok ? 'finished' : 'failed', data: { output: result.output, finished_at: timestamp() } }),
        unfinished: { records: [{ id: row.id, status: 'failed' }] },
      })
      continue
    }
    const output = `Running recipe "${recipe.name}" as ${recipe.user} on ${server.native.name}.\n${recipe.script.split('\n').length} line script accepted.`
    insertRecord({
      teamId: call.org.teamId,
      kind,
      serverId: server.id,
      parentId: recipe.id,
      status: 'finished',
      data: { output, finished_at: now, script: recipe.script, user: recipe.user },
    })
    recordEvent(call, server.id, `Running recipe ${recipe.name}.`, output)
  }
}

on('GET @/recipes/{recipe}/runs', (call) => {
  const { row: recipe } = recipeApi.find(call)
  return rowList(listRecords(call.org.teamId, 'recipe-run', { parentId: recipe.id }), row => runItem(call, recipe.id, row))
})

on('POST @/recipes/{recipe}/runs', (call) => {
  const { row } = recipeApi.find(call)
  run(call, { id: row.id, name: row.name ?? '', script: row.data.script, user: row.data.user }, 'recipe-run')
})

on('GET @/recipes/{recipe}/runs/{log}', (call) => {
  const { row: recipe } = recipeApi.find(call)
  const row = findRecord(call.org.teamId, 'recipe-run', idParam(call, 'log'))
  if (!row || row.parentId !== recipe.id)
    throw notFound()
  return runItem(call, recipe.id, row)
})

// ---------------------------------------------------------------------------
// Built-in recipes
// ---------------------------------------------------------------------------

function builtinItem(index: number): ForgeItem {
  const recipe = BUILTIN_SERVER_RECIPES[index]!
  return {
    id: index + 1,
    attrs: { name: recipe.name, user: 'root', info: recipe.description, script: recipe.script, created_at: null, updated_at: null },
    self: `forge-recipes/${index + 1}`,
  }
}

function builtinIndex(call: ForgeCall): number {
  const index = idParam(call, 'forgeRecipe') - 1
  mustExist(BUILTIN_SERVER_RECIPES[index])
  return index
}

on('GET /forge-recipes', () => BUILTIN_SERVER_RECIPES.map((_recipe, index) => builtinItem(index)))
on('GET /forge-recipes/{forgeRecipe}', call => builtinItem(builtinIndex(call)))
on('POST /forge-recipes/{forgeRecipe}/runs', (call) => {
  const index = builtinIndex(call)
  const recipe = BUILTIN_SERVER_RECIPES[index]!
  run(call, { id: index + 1, name: recipe.name, script: recipe.script, user: 'root' }, 'builtin-recipe-run')
})
