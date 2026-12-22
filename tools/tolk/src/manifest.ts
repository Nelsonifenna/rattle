import { encodeFields } from './wire.ts'
import type { Schema, Field } from './types.ts'
import { parseUnique, DuplicateKey } from './json.ts'
import { readFileSync } from 'node:fs'
import { resolve, isAbsolute } from 'node:path'
import { ToolError, type Manifest } from './types.ts'

function fail(code: string, message: string, details: Record<string, unknown> = {}): never {
    throw new ToolError(2, code, message, details)
}
function keys(o: Record<string, unknown>, allowed: string[], at: string): void {
    for (const k of Object.keys(o))
        if (!allowed.includes(k)) fail('MANIFEST_FIELD', `Unknown field ${at}.${k}`)
}
function object(v: unknown, at: string): Record<string, unknown> {
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail('MANIFEST_TYPE', `${at} must be an object`)
    return v as Record<string, unknown>
}
function str(v: unknown, at: string): string {
    if (typeof v !== 'string' || !v) fail('MANIFEST_TYPE', `${at} must be a non-empty string`)
    return v
}
function safeRelative(v: unknown, at: string): string {
    const s = str(v, at)
    if (isAbsolute(s) || s.split(/[\\/]/).includes('..'))
        fail('MANIFEST_PATH', `${at} must stay inside the project`, { path: s })
    return s
}
export function loadManifest(project: string): Manifest {
    const root = resolve(project),
        file = resolve(root, 'rattle-tolk.json')
    let raw: unknown
    try {
        raw = parseUnique(readFileSync(file, 'utf8'))
    } catch (e) {
        if (e instanceof DuplicateKey) fail('MANIFEST_DUPLICATE_KEY', e.message)
        if (e instanceof SyntaxError) fail('MANIFEST_JSON', e.message)
        if (e instanceof ToolError) throw e
        fail('MANIFEST_MISSING', `Cannot read ${file}`)
    }
    const o = object(raw, '$')
    keys(o, ['schema', 'profile', 'manifest', 'model', 'roles', 'cases', 'routes', 'limits'], '$')
    if (o.schema !== 1 || o.profile !== 'ton-internal-v1')
        fail('MANIFEST_VERSION', 'Unsupported manifest schema or profile')
    const manifest = safeRelative(o.manifest, 'manifest'),
        model = safeRelative(o.model, 'model')
    const rolesObj = object(o.roles, 'roles'),
        roles: Manifest['roles'] = {}
    for (const [name, val] of Object.entries(rolesObj)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) || name in Object.prototype)
            fail('MANIFEST_ROLE', 'Invalid role name')
        const r = object(val, `roles.${name}`)
        keys(r, ['contract', 'treasury'], `roles.${name}`)
        if ((typeof r.contract === 'string') === (typeof r.treasury === 'string'))
            fail('MANIFEST_ROLE', `roles.${name} must select exactly one role kind`)
        if (r.contract !== undefined && !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(String(r.contract)))
            fail('MANIFEST_ROLE', 'Invalid contract name')
        roles[name] =
            typeof r.contract === 'string'
                ? { contract: r.contract }
                : { treasury: str(r.treasury, `roles.${name}.treasury`) }
    }
    if (!Array.isArray(o.cases) || !o.cases.length) fail('MANIFEST_CASES', 'cases must be a non-empty array')
    const ids = new Set<string>()
    const cases = o.cases.map((v, i) => {
        const at = `cases[${i}]`,
            c = object(v, at)
        keys(c, ['id', 'test', 'deploy', 'initial', 'roots'], at)
        const id = str(c.id, `${at}.id`)
        if (!/^[a-zA-Z0-9_-]+$/.test(id) || id in Object.prototype)
            fail('MANIFEST_CASE_ID', 'Invalid case ID')
        if (ids.has(id)) fail('MANIFEST_CASE_ID', `Repeated case id ${id}`)
        ids.add(id)
        if (!Array.isArray(c.deploy) || !Array.isArray(c.roots))
            fail('MANIFEST_CASE', `${at}.deploy and roots must be arrays`)
        const deploy = c.deploy.map((x, j) => str(x, `${at}.deploy[${j}]`))
        if (new Set(deploy).size !== deploy.length) fail('MANIFEST_CASE', `${at}.deploy contains duplicates`)
        const initial = object(c.initial, `${at}.initial`)
        const roots = c.roots.map((x, j) => {
            const p = `${at}.roots[${j}]`,
                r = object(x, p)
            keys(r, ['from', 'to', 'type', 'args', 'bodyBoc64', 'valueNano', 'bounce'], p)
            const out: Record<string, unknown> = { from: str(r.from, `${p}.from`), to: str(r.to, `${p}.to`) }
            for (const k of ['type', 'bodyBoc64', 'valueNano'] as const)
                if (r[k] !== undefined) out[k] = str(r[k], `${p}.${k}`)
            if (r.args !== undefined) {
                if (!Array.isArray(r.args)) fail('MANIFEST_ROOT', `${p}.args must be array`)
                out.args = r.args
            }
            if (r.bounce !== undefined) {
                if (typeof r.bounce !== 'boolean') fail('MANIFEST_ROOT', `${p}.bounce must be boolean`)
                out.bounce = r.bounce
            }
            if (!!r.bodyBoc64 === (r.type !== undefined || r.args !== undefined))
                fail('MANIFEST_ROOT', `${p} requires bodyBoc64 or type and args`)
            for (const role of [out.from, out.to])
                if (!roles[role as string]) fail('MANIFEST_ROLE', `${p} references undeclared role ${role}`)
            return out
        })
        return {
            id,
            test: str(c.test, `${at}.test`),
            deploy,
            initial: initial as Manifest['cases'][number]['initial'],
            roots
        } as Manifest['cases'][number]
    })
    const routesRaw = o.routes
    if (!Array.isArray(routesRaw)) fail('MANIFEST_ROUTES', 'routes must be array')
    const routes = routesRaw.map((v, i): Manifest['routes'][number] => {
        const at = `routes[${i}]`,
            r = object(v, at)
        keys(r, ['from', 'to', 'type', 'bounce'], at)
        const bounce = r.bounce
        if (bounce !== 'none' && bounce !== 'only256') fail('MANIFEST_ROUTE', `${at}.bounce invalid`)
        return {
            from: str(r.from, `${at}.from`),
            to: str(r.to, `${at}.to`),
            type: str(r.type, `${at}.type`),
            bounce
        }
    })
    const l = object(o.limits, 'limits')
    keys(l, ['transactionsPerCase', 'traceBytesPerCase'], 'limits')
    for (const k of ['transactionsPerCase', 'traceBytesPerCase'])
        if (!Number.isSafeInteger(l[k]) || Number(l[k]) <= 0)
            fail('MANIFEST_LIMIT', `limits.${k} must be positive integer`)
    if (model !== 'verification' || manifest !== 'Acton.toml')
        fail('MANIFEST_PATH', 'Use verification and Acton.toml')
    if (new Set(cases.map((c) => c.test)).size !== cases.length) fail('MANIFEST_CASE', 'Ambiguous test names')
    for (const c of cases) {
        if (
            !c.deploy.length ||
            !c.roots.length ||
            c.deploy.some((n) => !roles[n]?.contract || !Object.hasOwn(c.initial, n)) ||
            Object.keys(c.initial).some((n) => !c.deploy.includes(n))
        )
            fail('MANIFEST_CASE', 'Invalid deployment list')
        for (const v of Object.values(c.initial))
            if (
                Object.values(object(v, 'initial')).some(
                    (x) => typeof x !== 'string' && typeof x !== 'boolean'
                )
            )
                fail('MANIFEST_CASE', 'Invalid storage value')
        for (const root of c.roots) {
            if (root.args?.some((x) => typeof x !== 'string' && typeof x !== 'boolean'))
                fail('MANIFEST_ROOT', 'Invalid argument')
            if (
                !roles[root.from]?.treasury ||
                !c.deploy.includes(root.to) ||
                (!root.bodyBoc64 && (!root.type || !root.args))
            )
                fail('MANIFEST_ROOT', 'Invalid root')
            if (
                root.valueNano !== undefined &&
                (!/^(0|[1-9][0-9]*)$/.test(root.valueNano) || BigInt(root.valueNano) >= 1n << 120n)
            )
                fail('MANIFEST_ROOT', 'Invalid amount')
        }
    }
    return {
        schema: 1,
        profile: 'ton-internal-v1',
        manifest,
        model,
        roles,
        cases,
        routes,
        limits: l as Manifest['limits']
    }
}

export function validateFields(m: Manifest, schema: Schema) {
    function invalid(path: string): never {
        throw new ToolError(2, 'UNSUPPORTED', 'Invalid manifest field', { path })
    }
    const contract = (name: string) => schema.contracts.find((c) => c.name === m.roles[name].contract)!
    for (const [i, c] of m.cases.entries()) {
        const prefix = '/cases/' + i
        const addresses = new Set(Object.keys(m.roles).filter((k) => m.roles[k].treasury))
        function validate([field, type]: Field, value: unknown, path: string) {
            if (type === 'address') {
                if (typeof value !== 'string' || !addresses.has(value)) invalid(path)
            } else {
                if (typeof value !== 'string' && typeof value !== 'boolean') invalid(path)
                try {
                    encodeFields([[field, type]], { [field]: value })
                } catch {
                    invalid(path)
                }
            }
        }
        for (const name of c.deploy) {
            const values = c.initial[name]
            const fields = contract(name).storage[1]
            const base = prefix + '/initial/' + name + '/'
            for (const key of Object.keys(values)) if (!fields.some(([k]) => k === key)) invalid(base + key)
            for (const f of fields) validate(f, values[f[0]], base + f[0])
            addresses.add(name)
        }
        for (const [j, root] of c.roots.entries()) {
            if (root.bodyBoc64) continue
            const base = prefix + '/roots/' + j
            const input =
                contract(root.to).inputs.find(([type]) => type === root.type) ?? invalid(base + '/type')
            if (root.args?.length !== input[2].length) invalid(base + '/args')
            input[2].forEach((field, k) => validate(field, root.args![k], base + '/args/' + k))
        }
    }
}
