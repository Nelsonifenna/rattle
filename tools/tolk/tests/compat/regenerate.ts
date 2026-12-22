import assert from 'node:assert/strict'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { json, save } from '../../src/proof.ts'
import type { Run } from './failures.ts'

export function regenerate(pair: string, run: Run, baseline: any) {
    const dir = pair + ' regenerated'
    cpSync(pair, dir, { recursive: true })
    const edit = (file: string, a: string, b: string) => {
        const path = join(dir, 'contracts', file + '.tolk'),
            src = readFileSync(path, 'utf8')
        assert(src.includes(a))
        writeFileSync(path, src.replaceAll(a, b))
    }
    assert.equal(run(dir, ['test']).model.key, baseline.model.key)
    edit('types', 'Add { q:', 'Add { requestId:')
    edit('Counter', 'a.q', 'a.requestId')
    edit('Relay', 'a.q', 'a.requestId')
    edit('Relay', 'Add { q:', 'Add { requestId:')
    const drift = run(dir, ['generate', '--check'], 2)
    assert.equal(drift.error.code, 'GENERATED_DRIFT')
    assert(drift.error.layouts.some((x: any) => x.before.name === 'q' && x.after.name === 'requestId'))
    run(dir, ['generate'])
    assert.equal(run(dir, ['test'], 3).error.code, 'LOCK_DRIFT')
    // Apply just the reviewed ABI changes to this disposable project, including on read-only CI
    const path = join(dir, 'verification/toolchain.lock.json')
    const lock = json(path)
    lock.interface = '08540e7eaeee6e46bbf067f154f863a759cc1c0d2520ff0f89e844d2538a5fdf'
    Object.assign(lock.definitions, {
        'generated/layout.json': '9c4fe140ad5909b470a370b60c9e5ae61509676d7b8c7cf2fae0c65f4d803ea8',
        'generated/schema.json': '1f8e5a1b490162fbd1b95145afcfdb105ca74cb13d8ae0a456a977e53a2a8ee6',
        'generated/src/lib.rt': '82a5e0167f5b2c7f4575c0f15996757f173f44ae3912da1a4e7c721b074436b3',
        'generated/vectors.json': '10eb0d3c14aeab9896d90b4ef4f803fae36c46425b3a7ec0dcf9aa9ee43d46c4'
    })
    save(path, lock)
    assert.equal(run(dir, ['test'], 5).error.code, 'MODEL_NOT_BUILT')
    const after = run(dir, ['check'])
    assert.equal(after.status, 'pass')
    assert.notEqual(after.model.key, baseline.model.key)
    assert.notEqual(after.model.hash, baseline.model.hash)
    assert.deepEqual(after.coverage, baseline.coverage)
    assert.equal(run(pair, ['test']).model.key, baseline.model.key)
    return {
        before: baseline.model.key,
        after: after.model.key,
        executable: after.model.hash,
        coverage: after.coverage
    }
}
