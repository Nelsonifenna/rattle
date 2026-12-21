import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    isApplicationExit,
    ToolError,
    type Contract,
    type Field,
    type Manifest,
    type Message,
    type Scalar,
    type Schema
} from './types.ts'

export function canonical(value: unknown): string {
    return JSON.stringify(value, (_, x) =>
        x && typeof x === 'object' && !Array.isArray(x)
            ? Object.fromEntries(
                  Object.keys(x)
                      .sort()
                      .map((k) => [k, x[k]])
              )
            : x
    )
}

export function schemaDigest(schema: Schema): Buffer {
    return createHash('sha256').update(canonical(schema)).digest()
}

function bad(path: string, reason: string): never {
    throw new ToolError(2, 'UNSUPPORTED', reason, { path })
}

type Json = Record<string, any>
function array(x: unknown, path: string): Json[] {
    if (!Array.isArray(x) || x.some((y) => !y || typeof y !== 'object')) bad(path, 'Expected ABI records')
    return x
}

function identifier(x: string, path: string): string {
    if (typeof x !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(x)) bad(path, 'Invalid ABI identifier')
    return x
}

function resolveContract(a: Json, name: string): Contract {
    for (const [k, v] of Object.entries({
        abi_schema_version: '1.0',
        compiler_name: 'tolk',
        compiler_version: '1.5.0',
        contract_name: name
    })) {
        if (a[k] !== v) bad('/' + k, 'Expected ' + v)
    }
    for (const k of [
        'incoming_external',
        'emitted_events',
        'struct_instantiations',
        'alias_instantiations'
    ]) {
        if (a[k]?.length) bad('/' + k, 'Outside the internal message profile')
    }
    if (Object.keys(a.storage ?? {}).some((k) => k !== 'storage_ty_idx'))
        bad('/storage', 'Expected a single storage type')
    const types = array(a.unique_types, '/unique_types')
    const declarations = new Map<number, Json>()
    const names = new Set<string>()
    for (const [i, d] of array(a.declarations, '/declarations').entries()) {
        const path = '/declarations/' + i
        const n = identifier(d.name, path + '/name')
        const t = types[d.ty_idx]
        if (
            !Number.isInteger(d.ty_idx) ||
            d.kind !== 'struct' ||
            t?.kind !== 'StructRef' ||
            t.struct_name !== n ||
            names.has(n) ||
            declarations.has(d.ty_idx) ||
            Object.keys(d).some(
                (k) => !['name', 'ty_idx', 'kind', 'fields', 'prefix', 'description', 'doc'].includes(k)
            )
        )
            bad(path, 'Expected a unique flat struct with default packing')
        declarations.set(d.ty_idx, d)
        names.add(n)
    }
    function layout(idx: number, path: string, prefix: boolean): Message {
        const decl = declarations.get(idx)
        if (!decl) bad(path, 'Unknown struct reference')
        const p = decl.prefix
        if (
            prefix
                ? p?.prefix_len !== 32 ||
                  !Number.isInteger(p.prefix_num) ||
                  p.prefix_num < 0 ||
                  p.prefix_num > 0xffffffff
                : p !== undefined
        )
            bad(path, 'Invalid prefix')
        const seen = new Set<string>()
        const fields = array(decl.fields, path + '/fields').map((f, i): Field => {
            const at = path + '/fields/' + i
            const n = identifier(f.name, at)
            if (
                seen.has(n) ||
                !Number.isInteger(f.ty_idx) ||
                Object.keys(f).some((k) => !['name', 'ty_idx', 'description', 'doc'].includes(k))
            )
                bad(at, 'Duplicate field or custom encoding')
            seen.add(n)
            const t = types[f.ty_idx]
            if (t?.kind === 'address' || t?.kind === 'bool') return [n, t.kind]
            if (t?.kind === 'uintN' && [8, 16, 32, 64].includes(t.n)) return [n, ('uint' + t.n) as Scalar]
            bad(at + '/ty_idx', 'Expected a supported scalar')
        })
        if (width(fields) + (prefix ? 32 : 0) > 1023) bad(path, 'Layout exceeds one cell')
        return [decl.name, prefix ? p.prefix_num.toString(16).padStart(8, '0') : '', fields]
    }
    function messages(key: string) {
        const result = array(a[key], '/' + key).map((m, i) =>
            layout(m.body_ty_idx, '/' + key + '/' + i + '/body_ty_idx', true)
        )
        if (new Set(result.map((m) => m[1])).size !== result.length) bad('/' + key, 'Duplicate opcode')
        return result.sort((x, y) => parseInt(x[1], 16) - parseInt(y[1], 16))
    }
    const getters = array(a.get_methods, '/get_methods')
        .map((g, i): Contract['getters'][number] => {
            const kind = types[g.return_ty_idx]?.kind
            if (
                !Number.isSafeInteger(g.tvm_method_id) ||
                g.parameters?.length !== 0 ||
                !Number.isInteger(g.return_ty_idx) ||
                !['int', 'bool'].includes(kind)
            )
                bad('/get_methods/' + i, `Unsupported getter ${name}.${String(g.name ?? i)}`)
            return [identifier(g.name, '/get_methods/' + i), g.tvm_method_id, kind]
        })
        .sort((a, b) => a[1] - b[1])
    if (new Set(getters.map((g) => g[1])).size !== getters.length) bad('/get_methods', 'Duplicate method ID')
    const errors = array(a.thrown_errors, '/thrown_errors')
        .map((e, i) => {
            if (e.kind !== 'plain_int' || !isApplicationExit(e.err_code))
                bad('/thrown_errors/' + i, 'Invalid application exit')
            return e.err_code
        })
        .sort((x, y) => x - y)
    const [storage, , fields] = layout(a.storage?.storage_ty_idx, '/storage/storage_ty_idx', false)
    return {
        name,
        storage: [storage, fields],
        inputs: messages('incoming_messages'),
        outputs: messages('outgoing_messages'),
        getters,
        errors
    }
}

export function resolveSchema(build: string, manifest: Manifest): Schema {
    const names = Object.values(manifest.roles).flatMap((r) => (r.contract ? [r.contract] : []))
    const { contracts } = inspectContracts(build, names, '/roles')
    for (const [i, r] of manifest.routes.entries()) {
        const from = contracts.find((c) => c.name === manifest.roles[r.from]?.contract)
        const to = contracts.find((c) => c.name === manifest.roles[r.to]?.contract)
        const send = from?.outputs.find((m) => m[0] === r.type)
        const receive = to?.inputs.find((m) => m[0] === r.type)
        if (
            !send ||
            canonical(send) !== canonical(receive) ||
            (r.bounce === 'only256' && width(send[2]) + 32 > 256)
        )
            bad('/routes/' + i, 'Incompatible message layouts')
    }
    return { schema: 1, profile: 'ton-internal-v1', contracts }
}

export function inspectContracts(build: string, names: string[], path = '/contracts'): Schema {
    const contracts = [...new Set(names)].sort().map((name) => {
        identifier(name, path)
        const abi = JSON.parse(readFileSync(join(build, 'abi', name + '.json'), 'utf8'))
        return resolveContract(abi, name)
    })
    return { schema: 1, profile: 'ton-internal-v1', contracts }
}

function width(fields: Field[]) {
    return fields.reduce((n, [, t]) => n + (t === 'bool' ? 1 : t === 'address' ? 267 : Number(t.slice(4))), 0)
}
