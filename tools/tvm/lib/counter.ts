import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, requireEvidence, root } from './data.ts'
import { lock } from './sources.ts'

export const sites = [
    { id: 'LDU', operation: 'LDU 64', requirement: 'Load the stored unsigned 64-bit sequence number' },
    {
        id: 'GREATER',
        operation: 'GREATER',
        requirement: 'Compare the request sequence number with the stored value'
    },
    {
        id: 'THROWIFNOT',
        operation: 'THROWIFNOT 402',
        requirement: 'Reject a repeated sequence number with exit 402'
    }
]

export async function counterProbe() {
    const { prepareActon, testActon } = await import('../../tolk/src/acton.ts')
    const { junitCases } = await import('../../tolk/src/trace.ts')
    const cwd = mkdtempSync(join(tmpdir(), 'tvm counter '))
    try {
        const tool = execFileSync('which', ['acton'], { encoding: 'utf8' }).trim()
        requireEvidence(digest(tool) === lock.counter.actonSha256, 'Expected Acton ' + lock.counter.acton)
        const sample = join(root, 'tools/tolk/examples/single')
        requireEvidence(
            digest(join(sample, 'tests/flow.test.tolk')) === lock.counter.testSha256,
            'Counter test changed'
        )
        const build = prepareActon(sample, join(cwd, 'project'))
        const code = join(build, 'boc/Counter.boc')
        const boc = digest(code)
        execFileSync(tool, ['disasm', code, '-o', 'Counter.tasm'], { cwd, timeout: 60000, stdio: 'pipe' })
        const disassembly = digest(join(cwd, 'Counter.tasm'))
        requireEvidence(
            boc === lock.counter.codeBocSha256 && disassembly === lock.counter.disassemblySha256,
            'Counter build differs from the pinned listing'
        )
        const lines = readFileSync(join(cwd, 'Counter.tasm'), 'utf8')
            .trimEnd()
            .split('\n')
            .map((s) => s.trim())
        const start = lines.indexOf('PUSHCTR c4')
        requireEvidence(start >= 0, 'Missing Counter storage read')
        const operations = sites.map((site) => {
            const index = lines.indexOf(site.operation, start)
            requireEvidence(index >= 0, site.operation)
            return { ...site, line: index + 1 }
        })
        requireEvidence(
            operations[0].line < operations[1].line && operations[1].line + 1 === operations[2].line,
            'Counter instruction order'
        )
        testActon(build)
        const tests = junitCases(join(build, 'junit'), [{ id: 'single', test: 'test single' }])
        requireEvidence(digest(code) === boc, 'Counter bytecode changed during the test')
        return { boc, disassembly, operations, tests, scope: 'Acton disassembly and contract test' }
    } finally {
        rmSync(cwd, { recursive: true, force: true })
    }
}
