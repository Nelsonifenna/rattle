import { Ajv2020 } from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import schema from '../schemas/obligations.schema.json' with { type: 'json' }
import { parseUnique } from './json.ts'
import { ToolError } from './types.ts'

type Obligation = {
    contract: string
    id: string
    module: string
    definition: string
    theorems?: string[]
    sources: string[]
    assumptions: string[]
    statement: string
    negative: string
}
const valid = new Ajv2020().compile<{ properties: Obligation[] }>(schema)

function fail(reason: string): never {
    throw new ToolError(3, 'PROOF_INPUT', reason)
}

function read(dir: string, name: string) {
    try {
        return parseUnique(readFileSync(join(dir, name + '.json'), 'utf8'))
    } catch {
        fail('Missing or invalid verification/' + name + '.json')
    }
}

// The reviewed scope stays independent of the registry being refreshed
export function obligations(dir: string, contracts: string[]) {
    const registry = read(dir, 'obligations')
    const scope = read(dir, 'scope')
    if (!valid(registry)) fail('Invalid obligation at ' + valid.errors?.[0]?.instancePath)
    if (
        !scope ||
        typeof scope !== 'object' ||
        Array.isArray(scope) ||
        Object.keys(scope).length !== contracts.length
    )
        fail('Unexpected contract scope')
    const bindings = new Map<string, string>()
    for (const contract of contracts) {
        const ids = (scope as Record<string, unknown>)[contract]
        if (!ids || typeof ids !== 'object' || Array.isArray(ids) || !Object.keys(ids).length)
            fail('Missing proof scope for ' + contract)
        for (const [id, target] of Object.entries(ids)) {
            if (typeof target !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id))
                fail('Invalid property ' + id)
            bindings.set(contract + '/' + id, target)
        }
    }
    for (const row of registry.properties) {
        const key = row.contract + '/' + row.id
        const target = [row.module + '::' + row.definition, ...(row.theorems ?? [])].join(' ')
        if (bindings.get(key) !== target) fail('Unexpected obligation ' + key)
        bindings.delete(key)
    }
    if (bindings.size) fail('Missing obligations ' + [...bindings.keys()].join(', '))
    return registry
}
