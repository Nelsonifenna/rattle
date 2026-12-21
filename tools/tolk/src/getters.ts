import { readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { ToolError, type Manifest, type Schema } from './types.ts'

type Assertion = {
    test: string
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
            /^[ \t]*expect\s*\(\s*\w+\s*\.\s*(\w+)\s*\(\s*\)\s*\)\s*\.toEqual\s*\(\s*(0x[\da-fA-F]+|\d+|true|false)\s*\)\s*;[ \t]*$/gm
        )) {
            const line = clean.slice(0, start + m.index).split('\n').length
            if (executed.has(line))
                result.push({
                    test: fn[1],
                    getter: m[1],
                    expected: m[2],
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
    return result
}

export function requireAssertions(m: Manifest, schema: Schema, rows: Assertion[]) {
    for (const c of m.cases) {
        for (const role of c.deploy) {
            const contract = schema.contracts.find((x) => x.name === m.roles[role].contract)!
            for (const [getter] of contract.getters) {
                if (!rows.some((a) => a.test === c.test && a.getter === getter))
                    throw new ToolError(5, 'GETTER_COVERAGE', 'Missing executed getter assertion', {
                        case: c.id,
                        test: c.test,
                        getter
                    })
            }
        }
    }
}
