import assert from 'node:assert/strict'
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadManifest } from '../../src/manifest.ts'
import { prepareActon, testActon } from '../../src/acton.ts'
import { readCase } from '../../src/trace.ts'
import { artifacts } from '../../src/evidence.ts'
import { compareCase } from '../../src/compare.ts'
import { callOracle } from '../../src/wire.ts'
import { resolveSchema } from '../../src/abi.ts'
import type { Run } from './failures.ts'
import { base, json, save } from '../../src/proof.ts'
import { ToolError } from '../../src/types.ts'

export function instances(project: string, work: string, binary: string, run: Run) {
    const m = loadManifest(project)
    const c = m.cases[0],
        root = c.roots[0]
    const path = join(project, 'tests/flow.test.tolk')
    const original = readFileSync(path)
    appendFileSync(path, readFileSync(join(base, 'fixtures/consecutive.tolk')))
    appendFileSync(path, readFileSync(join(base, 'tests/compat/instances.tolk')))
    const sequence = {
        ...c,
        id: 'sequence',
        test: 'test consecutive ids',
        roots: [root, ...[1, 2].map(() => ({ ...root, args: ['2', '1'] }))]
    }
    const two = {
        ...c,
        id: 'two',
        test: 'test two instances',
        deploy: ['c', 'd'],
        initial: { ...c.initial, d: { ...c.initial.c, n: '9' } },
        roots: [root, { ...root, to: 'd', args: ['1', '2'] }]
    }
    const dir = join(work, 'two receivers')
    cpSync(project, dir, { recursive: true, filter: (p) => !p.endsWith('/.rattle-tolk') })
    const config = join(dir, 'rattle-tolk.json')
    const roles = { ...m.roles, d: m.roles.c }
    save(config, { ...m, cases: [two], roles })
    const lockPath = join(dir, 'verification/toolchain.lock.json')
    const lock = json(lockPath)
    lock.scope.d = lock.scope.c
    save(lockPath, lock)
    const source = join(dir, 'tests/flow.test.tolk')
    const valid = readFileSync(source, 'utf8')
    const play = (code: number) =>
        run(dir, ['replay', '.rattle-tolk/runs/latest/bundle.json', '--case', 'two'], code)
    function verify(r: any) {
        assert.equal(r.traceCheck, 'matched')
        assert.deepEqual(
            r.getterAssertions.map((a: any) => [a.role, a.expected]),
            [
                ['c', '7'],
                ['d', '11']
            ]
        )
        assert.notEqual(r.getterAssertions[0].address, r.getterAssertions[1].address)
    }
    verify(run(dir, ['check']))
    verify(play(0))
    const second = 'expect(d.current()).toEqual(11);'
    for (const text of [
        valid.replace(second, ''),
        valid.replace(second, 'expect(c.current()).toEqual(7);'),
        valid.replace(second, 'expect(a.current()).toEqual(11);') +
            '\nfun address.current(self): int { return 11; }\n'
    ]) {
        writeFileSync(source, text)
        for (const r of [run(dir, ['test'], 5), play(5)]) assert.equal(r.error.code, 'GETTER_COVERAGE')
    }
    writeFileSync(source, valid)
    verify(run(dir, ['test']))
    save(config, { ...m, cases: [two], roles: Object.fromEntries(Object.entries(roles).reverse()) })
    verify(run(dir, ['test']))
    verify(play(0))
    const bounced = {
        ...c,
        id: 'duplicate',
        test: 'test duplicate bounce',
        roots: [root, { ...root, bounce: true }]
    }
    m.cases.push(sequence, two, bounced)
    m.roles = { d: { contract: 'Counter' }, ...m.roles }
    const build = prepareActon(project, join(work, 'extended'), m)
    testActon(build)
    const schema = resolveSchema(build, m),
        hashes = artifacts(build, schema, true)
    for (const item of [sequence, two, bounced]) {
        const obs = readCase(build, item, m)
        const check = () => compareCase(item, m, schema, obs, (r) => callOracle(binary, schema, r), hashes)
        assert.equal(check().steps, item.roots.length)
        if (item === bounced) {
            assert.deepEqual(check(), { transactions: 5, steps: 2 })
            const receipt = obs.at(-1)!
            assert.equal(receipt.treasury, true)
            const wallet = receipt.wallet
            receipt.wallet = 'wrong'
            assert.throws(check, (e: unknown) => e instanceof ToolError && e.code === 'TRACE_TREASURY')
            receipt.wallet = wallet
            assert.equal(check().steps, 2)
            obs.pop()
            assert.throws(check, (e: unknown) => e instanceof ToolError && e.code === 'BOUNCE_INVALID')
            obs.push(receipt)
            assert.equal(check().steps, 2)
        }
        if (item === two) {
            item.roots[1].to = 'c'
            assert.throws(check, (e: unknown) => e instanceof ToolError && e.code === 'TRACE_ROOT')
            item.roots[1].to = 'd'
            m.roles = Object.fromEntries(Object.entries(m.roles).reverse())
            assert.equal(check().steps, 2)
        }
    }
    return original
}
