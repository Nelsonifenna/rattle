import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, lstatSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { encodeFields } from './wire.ts'
import { beginCell } from '@ton/core'
import { schemaDigest, canonical } from './abi.ts'
import { ToolError, type Schema, type Field } from './types.ts'

export function generate(project: string, schema: Schema, check: boolean): void {
    const dir = join(project, 'verification', 'generated')
    const hash = schemaDigest(schema)
    const source = [
        '// Generated from the resolved ABI',
        'pub const SCHEMA_HASH: [u8; 32] = [' + [...hash].join(', ') + '];'
    ]
    const names = new Set<string>()
    function structure(name: string, fields: Field[]) {
        if (names.has(name)) throw new ToolError(2, 'IDENTIFIER_COLLISION', name)
        names.add(name)
        source.push('', 'pub struct ' + name + ' {')
        for (const [field, t] of fields)
            source.push(
                '    pub field_' +
                    field +
                    ': ' +
                    (t === 'address' ? '[u8; 32]' : t.replace('uint', 'u')) +
                    ','
            )
        source.push('}')
    }
    for (const c of schema.contracts) {
        structure(c.name + 'Storage', c.storage[1])
        for (const [direction, variants] of [
            ['In', c.inputs],
            ['Out', c.outputs]
        ] as const) {
            for (const [n, op, fields] of variants) {
                const name = c.name + direction + n
                structure(name, fields)
                source.push('pub const OP_' + name + ': u32 = 0x' + op + ';')
            }
        }
    }
    const layout = schema.contracts.map((c) => ({
        contract: c.name,
        storage: describe(c.storage[0], c.storage[1], false),
        inputs: c.inputs.map(([name, opcode, fields]) => ({ opcode, ...describe(name, fields, true) })),
        outputs: c.outputs.map(([name, opcode, fields]) => ({ opcode, ...describe(name, fields, true) }))
    }))
    const vectors = schema.contracts.flatMap((c) =>
        c.inputs.map(([type, opcode, fields]) => {
            const values = Object.fromEntries(
                fields.map(([field, t], i) => [
                    field,
                    t === 'bool'
                        ? true
                        : t === 'address'
                          ? '0:' + (i + 1).toString(16).padStart(64, '0')
                          : String(i + 1)
                ])
            )
            const body = beginCell()
                .storeUint(parseInt(opcode, 16), 32)
                .storeSlice(encodeFields(fields, values).beginParse())
                .endCell()
            return {
                contract: c.name,
                type,
                values,
                bits: body.bits.length,
                bodyBoc64: body.toBoc().toString('base64')
            }
        })
    )
    const files: Record<string, string> = {
        'BUILD.bazel':
            'load("@rattle//bazel:rules.bzl", "rattle_library")\n\nrattle_library(\n    name = "generated",\n    visibility = ["//visibility:public"],\n)\n',
        'schema.json': canonical(schema) + '\n',
        'layout.json':
            JSON.stringify({ schema: 1, digest: hash.toString('hex'), contracts: layout }, null, 2) + '\n',
        'vectors.json':
            JSON.stringify({ schema: 1, digest: hash.toString('hex'), messages: vectors }, null, 2) + '\n',
        'src/lib.rt': source.join('\n') + '\n'
    }
    for (const p of [dirname(dir), dir, join(dir, 'src'), ...Object.keys(files).map((k) => join(dir, k))]) {
        if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
            throw new ToolError(2, 'UNSAFE_PATH', 'Symlink in generated tree')
    }
    const changed = Object.keys(files).filter(
        (k) => !existsSync(join(dir, k)) || readFileSync(join(dir, k), 'utf8') !== files[k]
    )
    const extra = existsSync(dir)
        ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
              (k) => k !== 'src' && !Object.hasOwn(files, k)
          )
        : []
    if (extra.length || (check && changed.length))
        throw new ToolError(2, 'GENERATED_DRIFT', 'Review the ABI and run rattle-tolk generate', {
            changed,
            extra,
            layouts: layoutChanges(join(dir, 'layout.json'), layout)
        })
    if (!check)
        for (const file of changed) {
            mkdirSync(dirname(join(dir, file)), { recursive: true })
            writeFileSync(join(dir, file), files[file])
        }
}

function describe(name: string, fields: Field[], opcode: boolean) {
    let bit = opcode ? 32 : 0
    const rows = fields.map(([field, type]) => {
        const bits = type === 'address' ? 267 : type === 'bool' ? 1 : Number(type.slice(4))
        const row = { name: field, type, offset: bit, bits }
        bit += bits
        return row
    })
    return { name, bits: bit, fields: rows }
}

function layoutChanges(file: string, current: unknown) {
    if (!existsSync(file)) return []
    let previous
    try {
        previous = JSON.parse(readFileSync(file, 'utf8')).contracts
    } catch {
        return [{ path: file, reason: 'Invalid layout' }]
    }
    const changes: { path: string; before: unknown; after: unknown }[] = []
    function visit(path: string, a: any, b: any) {
        if (a === b) return
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            if ('offset' in a && 'offset' in b) {
                if (canonical(a) !== canonical(b)) changes.push({ path, before: a, after: b })
                return
            }
            for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) visit(path + '/' + k, a[k], b[k])
        } else changes.push({ path, before: a ?? null, after: b ?? null })
    }
    visit('/contracts', previous, current)
    return changes
}
