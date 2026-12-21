import assert from 'node:assert/strict'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadManifest } from '../../src/manifest.ts'
import { prepareActon, testActon } from '../../src/acton.ts'
import { readCase } from '../../src/trace.ts'
import { artifacts } from '../../src/evidence.ts'
import { compareCase } from '../../src/compare.ts'
import { callOracle } from '../../src/wire.ts'
import { resolveSchema } from '../../src/abi.ts'
import { base } from '../../src/proof.ts'
import { ToolError } from '../../src/types.ts'

export function instances(project: string, work: string, binary: string) {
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
