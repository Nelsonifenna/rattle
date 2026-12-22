import { spawnSync } from 'node:child_process'
import { beginCell } from '@ton/core'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { ToolError, type Manifest, type Schema } from './types.ts'

type Assertion = {
    test: string
    receiver: string
    getter: string
    expected: string
    file: string
    line: number
    evidence: string
}

// Preserve offsets while removing literals and comments
export function assertions(source: string, file: string, executed: Set<number>) {
    const clean = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"/g, (token) =>
        token.replace(/[^\n]/g, ' ')
    )
    const result: Assertion[] = []
    for (const fn of clean.matchAll(/\bget\s+fun\s+`([^`]+)`\s*\(\s*\)\s*\{/g)) {
        const start = fn.index + fn[0].length
        let depth = 1,
            end = start
        for (; end < clean.length && depth; end++) {
            if (clean[end] === '{') depth++
            if (clean[end] === '}') depth--
        }
        const body = clean.slice(start, end - 1)
        for (const m of body.matchAll(
            /^[ \t]*expect\s*\(\s*(\w+)\s*\.\s*(\w+)\s*\(\s*\)\s*\)\s*\.toEqual\s*\(\s*(0x[\da-fA-F]+|\d+|true|false)\s*\)\s*;[ \t]*$/gm
        )) {
            const line = clean.slice(0, start + m.index).split('\n').length
            if (executed.has(line))
                result.push({
                    test: fn[1],
                    receiver: m[1],
                    getter: m[2],
                    expected: m[3],
                    file,
                    line,
                    evidence: 'Acton executed this assertion in a passing test'
                })
        }
    }
    return result
}

export function readAssertions(project: string, m: Manifest, schema: Schema) {
    const records = readFileSync(join(project, 'build/tests.info'), 'utf8').split('end_of_record')
    const result: Assertion[] = []
    for (const entry of records) {
        const src = /^SF:(.+)$/m.exec(entry)?.[1]
        if (!src) continue
        const path = resolve(project, src)
        const file = relative(project, path)
        if (!file.startsWith('tests/') || !file.endsWith('.tolk')) continue
        const executed = new Set([...entry.matchAll(/^DA:(\d+),([1-9]\d*)/gm)].map((x) => Number(x[1])))
        for (const a of assertions(readFileSync(path, 'utf8'), file, executed)) {
            const c = m.cases.find((x) => x.test === a.test)
            if (
                c?.deploy.some((role) =>
                    schema.contracts
                        .find((x) => x.name === m.roles[role].contract)
                        ?.getters.some(([name]) => name === a.getter)
                )
            )
                result.push(a)
        }
    }

    if (!result.length) return []

    // Raw transactions omit getters. Record the typed receiver beside each passing assertion
    // in a second run of the isolated tests, leaving the original traces and coverage intact
    const probes = result.map(() => 'build/' + randomUUID())
    const sources = new Map<string, string[]>()
    for (const [i, a] of result.entries()) {
        const path = join(project, a.file)
        const lines = sources.get(path) ?? readFileSync(path, 'utf8').split('\n')
        const c = m.cases.find((x) => x.test === a.test)!
        const methods = schema.contracts.filter(
            (x) =>
                c.deploy.some((role) => m.roles[role].contract === x.name) &&
                x.getters.some(([name]) => name === a.getter)
        )
        lines[a.line - 1] += ` ${a.receiver}.rattleProbe${i}();`
        for (const x of methods) {
            const tag = schema.contracts.indexOf(x)
            lines.push(`fun ${x.name}.rattleProbe${i}(self) {
    val data = beginCell().storeUint(${tag}, 16).storeAddress(self.address).storeUint(0, 5);
    assert (fs.writeBytes("${probes[i]}", data.endCell().beginParse())) throw 990;
}`)
        }
        sources.set(path, lines)
    }
    for (const [path, lines] of sources) writeFileSync(path, 'import "@acton/fs"\n' + lines.join('\n'))
    const check = spawnSync('acton', ['test', '--fuzz-seed', '42', '--no-studio-reporting'], {
        cwd: project,
        timeout: 120000,
        encoding: 'utf8'
    })
    if (check.error || check.signal)
        throw new ToolError(5, 'ACTON_FAILED', 'Could not check getter receivers')
    if (check.status !== 0) return []
    return result.flatMap((a, i) => {
        const path = join(project, probes[i])
        if (!existsSync(path)) return []
        const data = readFileSync(path)
        if (data.length !== 36) return []
        const contract = schema.contracts[data.readUInt16BE()]?.name
        const address = beginCell().storeBuffer(data.subarray(2)).endCell().beginParse().loadAddress()
        return [{ ...a, contract, address: address.toRawString() }]
    })
}

export function requireAssertions(
    m: Manifest,
    schema: Schema,
    rows: (Assertion & {
        address: string
        contract: string
        role?: string
    })[],
    deployments: Map<string, string>[],
    replay: boolean
) {
    for (const [i, c] of m.cases.entries()) {
        for (const role of c.deploy) {
            const contract = schema.contracts.find((x) => x.name === m.roles[role].contract)!
            for (const [getter] of contract.getters) {
                const matches = rows.filter(
                    (a) =>
                        a.test === c.test &&
                        a.getter === getter &&
                        a.contract === contract.name &&
                        a.address === deployments[i].get(role) &&
                        (!replay || a.role === role)
                )
                if (!matches.length)
                    throw new ToolError(5, 'GETTER_COVERAGE', 'Missing executed getter assertion', {
                        case: c.id,
                        test: c.test,
                        role,
                        getter
                    })
                for (const row of matches) row.role = role
            }
        }
    }
}
